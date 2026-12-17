import { neon } from "@neondatabase/serverless";
import { drizzle as drizzleNeonHttp } from "drizzle-orm/neon-http";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePostgresJs } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export * from "./schema";
export { schema };

/** The Drizzle database type shared by Workers and Node code. Query code is written once against it. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/**
 * Cloudflare Workers: Neon serverless driver over HTTP, one request per query, no pooling.
 * Note: the HTTP driver does not support interactive transactions; use db.batch-style writes or jobs.
 */
export function createWorkerDb(databaseUrl: string): Db {
  return drizzleNeonHttp({ client: neon(databaseUrl), schema }) as unknown as Db;
}

export interface NodeDb {
  db: Db;
  /** Close the connection pool; call when a job finishes. */
  close: () => Promise<void>;
}

/** Node jobs (GitHub Actions): postgres.js with a direct connection. */
export function createNodeDb(databaseUrl: string, opts: { max?: number } = {}): NodeDb {
  const client = postgres(databaseUrl, { max: opts.max ?? 5, prepare: false, onnotice: () => {} });
  const db = drizzlePostgresJs({ client, schema }) as unknown as Db;
  return { db, close: () => client.end({ timeout: 5 }) };
}

/** Query helpers re-exported so every package uses this package's single drizzle-orm instance. */
export { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
