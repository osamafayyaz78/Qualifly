/** Test helpers: a scripted LLM behind the real budget guard, throwaway databases and row builders. */

import type { QuestionFieldType } from "@qualifly/core";
import { type ATS, KNOCKOUT_TAXONOMY_VERSION, newId, newShortId } from "@qualifly/core";
import {
  companies,
  createNodeDb,
  type Db,
  type NodeDb,
  postingQuestions,
  postings,
  questions,
  sql,
} from "@qualifly/db";
import { runMigrations } from "@qualifly/db/migrate";
import {
  createFakeSettings,
  createFakeUsageStore,
  createGuardedLlmClient,
  createLogger,
  type LlmTransport,
  type UsageStore,
} from "@qualifly/platform";

export const silentLog = createLogger({ write: () => {} });

export interface ScriptedCall {
  tier: "small" | "large";
  kind: "question" | "description";
  prompt: string;
  system: string;
  cacheSystem: boolean;
  temperature: number | undefined;
  maxOutputTokens: number;
}

export type Responder = (call: ScriptedCall, index: number) => string | object | Error;

/**
 * A guarded LlmClient (real budget guard, retry and validation) whose transport answers from `respond`.
 * Objects are JSON-encoded. `calls` records every transport call.
 */
export function scriptedLlm(
  respond: Responder,
  opts: { settings?: ReturnType<typeof createFakeSettings>; usage?: UsageStore; delayMs?: number } = {},
) {
  const settings = opts.settings ?? createFakeSettings();
  const calls: ScriptedCall[] = [];
  let active = 0;
  let maxActive = 0;
  const transport: LlmTransport = {
    async complete(req) {
      const call: ScriptedCall = {
        tier: req.model.includes("haiku") ? "small" : "large",
        kind: req.system.includes("job application form questions") ? "question" : "description",
        prompt: req.prompt,
        system: req.system,
        cacheSystem: req.cacheSystem === true,
        temperature: req.temperature,
        maxOutputTokens: req.maxOutputTokens,
      };
      calls.push(call);
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        const out = respond(call, calls.length - 1);
        if (out instanceof Error) throw out;
        return {
          text: typeof out === "string" ? out : JSON.stringify(out),
          inputTokens: 100,
          outputTokens: 20,
          cacheWriteTokens: 0,
          cacheReadTokens: 900,
          model: req.model,
        };
      } finally {
        active--;
      }
    },
  };
  const usage = opts.usage ?? createFakeUsageStore();
  const client = createGuardedLlmClient({ transport, usage, settings });
  return { client, calls, settings, usage, maxActive: () => maxActive };
}

/** A question-classification response. */
export function qResult(conditions: object[], confidence: number, isScreening = conditions.length > 0) {
  return { isScreening, conditions, confidence, note: null };
}

export const SPONSORSHIP = { type: "sponsorship", sponsorshipAvailable: null };
export const US_LOCATION = {
  type: "location",
  allowed: { countries: ["United States"], regions: [], subdivisions: [] },
  excludedCountries: [],
};

export const testDbUrl = process.env.TEST_DATABASE_URL;

/** A fresh database with every migration applied; dropped by `drop()`. */
export async function createTempDatabase(): Promise<NodeDb & { url: string; drop: () => Promise<void> }> {
  const base = testDbUrl as string;
  const name = `qtest_knockouts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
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

export async function addCompany(db: Db, ats: ATS = "greenhouse"): Promise<string> {
  const id = newId();
  await db.insert(companies).values({ id, name: `Co ${id.slice(-6)}`, ats, boardSlug: `co-${newShortId()}` });
  return id;
}

export async function addPosting(
  db: Db,
  companyId: string,
  opts: {
    description?: string | null;
    remote?: boolean | null;
    firstSeenAt?: Date;
    language?: "en" | "other" | null;
    status?: "pending" | "done" | "failed" | "budget_paused" | "skipped";
    ats?: ATS;
  } = {},
): Promise<string> {
  const id = newId();
  const shortId = newShortId();
  const at = opts.firstSeenAt ?? new Date("2026-12-18T00:00:00Z");
  await db.insert(postings).values({
    id,
    companyId,
    ats: opts.ats ?? "greenhouse",
    boardSlug: "b",
    externalJobId: id,
    title: "Backend Engineer",
    itTrack: "backend",
    remote: opts.remote === undefined ? true : opts.remote,
    applyUrl: "https://example.com/apply",
    jobUrl: "https://example.com/job",
    descriptionText: opts.description === undefined ? null : opts.description,
    contentHash: "h",
    shortId,
    urlSlug: `co/backend-${shortId}`,
    firstSeenAt: at,
    lastSeenAt: at,
    lastChangedAt: at,
    language: opts.language ?? null,
    normalizationStatus: opts.status ?? "pending",
  });
  return id;
}

export async function addFormQuestion(
  db: Db,
  text: string,
  opts: { fieldType?: QuestionFieldType; options?: string[] | null; textHash?: string } = {},
): Promise<string> {
  const id = newId();
  await db.insert(questions).values({
    id,
    textHash: opts.textHash ?? `hash-${id}`,
    text,
    source: "form",
    fieldType: opts.fieldType ?? "single_select",
    options:
      opts.options === undefined
        ? [{ label: "Yes" }, { label: "No" }]
        : (opts.options?.map((label) => ({ label })) ?? null),
    status: "pending",
    taxonomyVersion: KNOCKOUT_TAXONOMY_VERSION,
  });
  return id;
}

export async function link(db: Db, postingId: string, questionId: string, position: number, required = true) {
  await db.insert(postingQuestions).values({ postingId, questionId, position, required });
}

/** An English description long enough to be judged, with the given requirement sentences in it. */
export function englishDescription(...requirements: string[]): string {
  return [
    "We are a small team building developer tools for the cloud, and we are hiring.",
    "In this role you will work with our engineers to design and ship reliable services for our customers.",
    "You will own features end to end, from the first sketch to the production rollout and the follow-up.",
    "We value clear writing, kind reviews and the habit of asking questions early in the process.",
    ...requirements,
    "We offer flexible schedules, a learning budget and the chance to shape the product with us.",
  ].join("\n");
}
