/** Test helpers: recorded fixtures, a URL-routed fake fetch, a fake clock and throwaway databases. */
import { readFileSync } from "node:fs";
import { createNodeDb, type NodeDb, sql } from "@qualifly/db";
import { runMigrations } from "@qualifly/db/migrate";
import { createLogger } from "@qualifly/platform";
import { createHttpClient, type HttpClient } from "../src/http";

export const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

export const silentLog = createLogger({ write: () => {} });

export type Route = string | { status: number; body?: string; headers?: Record<string, string> };

/**
 * fetch that answers from a table of "host/path" prefixes (query string ignored unless the key has one).
 * Unknown URLs get a 404. Every requested URL is recorded in `calls`.
 */
export function routedFetch(
  routes: Record<string, Route | (() => Route)>,
): typeof fetch & { calls: string[] } {
  const calls: string[] = [];
  const impl = async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url.href);
    const withQuery = `${url.host}${url.pathname}${url.search}`;
    const withoutQuery = `${url.host}${url.pathname}`;
    const entry = routes[withQuery] ?? routes[withoutQuery];
    const route = typeof entry === "function" ? entry() : entry;
    if (route === undefined) return new Response('{"error":"not found"}', { status: 404 });
    if (typeof route === "string") return new Response(route, { status: 200 });
    return new Response(route.body ?? "", { status: route.status, headers: route.headers ?? {} });
  };
  return Object.assign(impl as typeof fetch, { calls });
}

/** HTTP client with no real waiting: backoff and host gaps resolve immediately. */
export function testHttp(fetchImpl: typeof fetch): HttpClient {
  return createHttpClient({
    userAgent: "QualiflyBot/1.0 (test)",
    fetchImpl,
    sleep: async () => {},
    hostPolicies: {
      "*": { concurrency: 16, minGapMs: 0 },
      "apply.workable.com": { concurrency: 16, minGapMs: 0 },
    },
  });
}

/**
 * Deterministic clock for code that takes `now` and `sleep`: timers fire in time order when `run` drives them.
 */
export class FakeClock {
  t = 0;
  private timers: { at: number; seq: number; resolve: () => void }[] = [];
  private seq = 0;
  readonly sleeps: number[] = [];

  now = (): number => this.t;

  sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    return new Promise((resolve) =>
      this.timers.push({ at: this.t + Math.max(0, ms), seq: this.seq++, resolve }),
    );
  };

  /** Advances time timer by timer until `work` settles. */
  async run<T>(work: Promise<T>): Promise<T> {
    let settled = false;
    const done = work.finally(() => {
      settled = true;
    });
    while (!settled) {
      await new Promise((r) => setImmediate(r));
      if (settled) break;
      this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = this.timers.shift();
      if (!next) continue;
      this.t = Math.max(this.t, next.at);
      next.resolve();
    }
    return done;
  }
}

export const testDbUrl = process.env.TEST_DATABASE_URL;

/**
 * A fresh database with every migration applied, so tests can count rows and crawl "all enabled boards"
 * without seeing other test files' data. Dropped by `drop()`.
 */
export async function createTempDatabase(): Promise<NodeDb & { url: string; drop: () => Promise<void> }> {
  const base = testDbUrl as string;
  const name = `qtest_sources_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = createNodeDb(base, { max: 1 });
  await admin.db.execute(sql.raw(`create database "${name}"`));
  const u = new URL(base);
  u.pathname = `/${name}`;
  const url = u.toString();
  await runMigrations(url);
  const conn = createNodeDb(url, { max: 4 });
  return {
    ...conn,
    url,
    drop: async () => {
      await conn.close();
      await admin.db.execute(sql.raw(`drop database if exists "${name}" with (force)`));
      await admin.close();
    },
  };
}
