/**
 * The daily normalization run (Spec 02 §7.2, §7.8–7.10, Q13, Q23):
 * 1. validate overrides (an invalid file fails before any LLM call) and re-apply them;
 * 2. optionally reset questions classified with an older prompt (`--reclassify`);
 * 3. detect the language of postings with none;
 * 4. process English postings that are `pending` or `budget_paused`, remote first, newest first: their pending form
 *    questions (shared across postings, classified once), then their description;
 * 5. up to `llm.concurrency` LLM calls at once; stop starting new postings after `normalize.max_minutes`;
 * 6. on LLM_BUDGET_EXHAUSTED or LLM_PAUSED stop, mark every unfinished selected posting `budget_paused`, and
 *    succeed with `budgetPaused: true`.
 */
import { AppError, type Condition } from "@qualifly/core";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  llmUsage,
  ne,
  or,
  postingQuestions,
  postings,
  questions,
  sql,
} from "@qualifly/db";
import {
  type CompleteJsonRequest,
  isProviderAccountError,
  isTransportFailure,
  type LlmClient,
} from "@qualifly/platform";
import type { z } from "zod";
import { classifyQuestion, type DecideContext, decideContext } from "./classify-question";
import { type ExtractContext, extractDescription } from "./extract-description";
import { detectLanguage } from "./language";
import { loadOverrides, type Override, overrideConditions, parseOverrides } from "./overrides";
import { PROMPT_VERSION as DESCRIPTION_PROMPT_VERSION } from "./prompts/description";
import { PROMPT_VERSION as QUESTION_PROMPT_VERSION } from "./prompts/question";
import {
  type Counters,
  emptyCounters,
  errorMessage,
  isBudgetStop,
  isRunStop,
  type NormalizeDeps,
  ProviderStop,
  type QuestionRow,
  topMappingErrors,
  truncate,
} from "./types";

/** Failed extraction runs before a posting is `failed` (§7.5 step 6). */
export const MAX_EXTRACTION_ATTEMPTS = 3;

export interface NormalizeOptions {
  /** Max postings this run (manual trials). */
  limit?: number;
  /** One posting. */
  postingId?: string;
  /** §7.10. The caller checks the PASSED file first. */
  reclassify?: boolean;
  /** Default: settings normalize.max_minutes (45). */
  maxMinutes?: number;
}

/** job_runs.stats of `normalize` (§7.9). */
export interface NormalizeStats extends Omit<Counters, "mappingErrors"> {
  postingsSelected: number;
  postingsDone: number;
  postingsSkippedLanguage: number;
  postingsFailed: number;
  llmCalls: number;
  llmCostUsd: number;
  budgetPaused: boolean;
  /** The run stopped on a provider-wide failure (auth, credit, or 5 transport failures in a row; D36). */
  providerStopped: boolean;
  /** Why the run stopped early, for the summary; null when it did not. */
  stopReason: string | null;
  timeLimitHit: boolean;
  durationMs: number;
  /** Questions reset by --reclassify (0 otherwise). */
  questionsReset: number;
  /** Override rows reset to pending because their entry was removed from overrides.json. */
  overridesRemoved: number;
  /** The most frequent mapping errors of the run ("12× unknown region \"Europe\"; 5× …"), so missing places or
   * names can be added. Empty when there were none. */
  topMappingErrors: string;
}

function withoutMappingErrors(c: Counters): Omit<Counters, "mappingErrors"> {
  const { mappingErrors: _omit, ...rest } = c;
  return rest;
}

/** Transport failures in a row (any item) that stop the run (D36). */
export const MAX_CONSECUTIVE_TRANSPORT_FAILURES = 5;

/**
 * Wraps a client: injects the job run id, limits calls in flight, counts calls, and turns provider-wide failures
 * into a ProviderStop (D36): an account error (auth, permission, credit) at once, or the 5th transport failure in a
 * row. After a stop every further call throws ProviderStop without reaching the provider.
 */
export function limitedClient(
  llm: LlmClient,
  opts: { concurrency: number; jobRunId?: string; maxConsecutiveFailures?: number },
): LlmClient & { calls: () => number; stopped: () => string | null } {
  let active = 0;
  let calls = 0;
  let streak = 0;
  let stopped: string | null = null;
  const maxStreak = opts.maxConsecutiveFailures ?? MAX_CONSECUTIVE_TRANSPORT_FAILURES;
  const waiting: Array<() => void> = [];
  const acquire = async () => {
    if (active >= opts.concurrency) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };
  const withMeta = async <S extends z.ZodType>(req: CompleteJsonRequest<S>) => {
    await acquire();
    try {
      if (stopped) throw new ProviderStop(stopped);
      calls++;
      try {
        const res = await llm.completeJsonWithMeta({
          ...req,
          ...(opts.jobRunId ? { jobRunId: opts.jobRunId } : {}),
        });
        streak = 0;
        return res;
      } catch (err) {
        if (isProviderAccountError(err)) {
          stopped = `provider refused the account: ${truncate(errorMessage(err), 160)}`;
          throw new ProviderStop(stopped);
        }
        if (isTransportFailure(err)) {
          streak++;
          if (streak >= maxStreak) {
            stopped = `${streak} provider failures in a row; last: ${truncate(errorMessage(err), 140)}`;
            throw new ProviderStop(stopped);
          }
        }
        throw err;
      }
    } finally {
      release();
    }
  };
  return {
    completeJsonWithMeta: withMeta,
    completeJson: async (req) => (await withMeta(req)).value,
    calls: () => calls,
    stopped: () => stopped,
  };
}

/** Key-order-independent JSON, to compare stored jsonb with the overrides file. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/**
 * Keeps stored questions in step with overrides.json (§7.8): applies an entry to rows whose method is not
 * `override` or whose stored conditions differ from the file (an edited entry), and resets rows decided by an
 * override whose entry was removed back to `pending` (their postings too, so they are classified again).
 * `isScreening` has no column; an entry's effect is its conditions. Returns rows changed and rows reset.
 */
export async function applyOverrides(
  deps: NormalizeDeps,
  overrides: Override[],
): Promise<{ applied: number; removed: number }> {
  const now = deps.now?.() ?? new Date();
  let applied = 0;
  for (const o of overrides) {
    const rows = await deps.db
      .select({
        id: questions.id,
        text: questions.text,
        method: questions.method,
        conditions: questions.conditions,
      })
      .from(questions)
      .where(and(eq(questions.textHash, o.textHash), eq(questions.source, o.source)));
    for (const r of rows) {
      const conditions: Condition[] = overrideConditions(o, r.text);
      if (r.method === "override" && canonical(r.conditions) === canonical(conditions)) continue;
      await deps.db
        .update(questions)
        .set({
          status: "classified",
          method: "override",
          conditions,
          knockoutType: conditions[0]?.type ?? null,
          confidence: 1,
          model: null,
          promptVersion: null,
          classifiedAt: now,
          attempts: 0,
          lastError: null,
        })
        .where(eq(questions.id, r.id));
      applied++;
    }
  }

  const keys = new Set(overrides.map((o) => `${o.source}:${o.textHash}`));
  const decided = await deps.db
    .select({ id: questions.id, textHash: questions.textHash, source: questions.source })
    .from(questions)
    .where(eq(questions.method, "override"));
  const orphans = decided.filter((r) => !keys.has(`${r.source}:${r.textHash}`)).map((r) => r.id);
  for (let i = 0; i < orphans.length; i += 1000) {
    const chunk = orphans.slice(i, i + 1000);
    await deps.db
      .update(questions)
      .set({
        status: "pending",
        method: null,
        conditions: null,
        knockoutType: null,
        confidence: null,
        attempts: 0,
      })
      .where(inArray(questions.id, chunk));
    await requeuePostingsOf(deps, chunk);
  }
  return { applied, removed: orphans.length };
}

/** Postings linked to these questions go back to `pending` with their attempts reset (never `skipped` ones). */
async function requeuePostingsOf(deps: NormalizeDeps, questionIds: string[]): Promise<void> {
  if (questionIds.length === 0) return;
  await deps.db
    .update(postings)
    .set({ normalizationStatus: "pending", normalizationAttempts: 0 })
    .where(
      and(
        ne(postings.normalizationStatus, "skipped"),
        inArray(
          postings.id,
          deps.db
            .select({ id: postingQuestions.postingId })
            .from(postingQuestions)
            .where(inArray(postingQuestions.questionId, questionIds)),
        ),
      ),
    );
}

/**
 * --reclassify (§7.10): LLM-classified questions with an older prompt version, and questions sent to review by 3
 * failed runs (`failed_attempts`), go back to `pending`, with the postings linked to them; `failed` postings get
 * their attempts reset and become selectable again. Returns the number of questions reset.
 */
export async function resetForReclassify(deps: NormalizeDeps): Promise<number> {
  const reset = await deps.db
    .update(questions)
    .set({
      status: "pending",
      method: null,
      attempts: 0,
      lastError: null,
      conditions: null,
      knockoutType: null,
      confidence: null,
    })
    .where(
      or(
        eq(questions.method, "failed_attempts"),
        and(
          inArray(questions.method, ["llm_small", "llm_large"]),
          or(
            and(
              eq(questions.source, "form"),
              sql`${questions.promptVersion} is distinct from ${QUESTION_PROMPT_VERSION}`,
            ),
            and(
              eq(questions.source, "description"),
              sql`${questions.promptVersion} is distinct from ${DESCRIPTION_PROMPT_VERSION}`,
            ),
          ),
        ),
      ),
    )
    .returning({ id: questions.id });
  const ids = reset.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 1000) await requeuePostingsOf(deps, ids.slice(i, i + 1000));
  await deps.db
    .update(postings)
    .set({ normalizationStatus: "pending", normalizationAttempts: 0, normalizationAttemptedAt: null })
    .where(eq(postings.normalizationStatus, "failed"));
  return ids.length;
}

/** Step 1 of §7.2: language for every posting with none. Returns how many were marked `skipped`. */
export async function detectLanguages(deps: NormalizeDeps, postingId?: string): Promise<number> {
  let skipped = 0;
  for (;;) {
    const batch = await deps.db
      .select({ id: postings.id, text: postings.descriptionText, status: postings.normalizationStatus })
      .from(postings)
      .where(
        and(
          // Language unknown, or a posting Spec 01 re-queued after it was skipped (its text changed): detect again.
          or(
            isNull(postings.language),
            and(eq(postings.language, "other"), eq(postings.normalizationStatus, "pending")),
          ),
          postingId ? eq(postings.id, postingId) : undefined,
        ),
      )
      .orderBy(asc(postings.id))
      .limit(500);
    if (batch.length === 0) return skipped;
    const en = batch.filter((p) => detectLanguage(p.text) === "en").map((p) => p.id);
    const other = batch.filter((p) => !en.includes(p.id));
    if (en.length) await deps.db.update(postings).set({ language: "en" }).where(inArray(postings.id, en));
    if (other.length) {
      await deps.db
        .update(postings)
        .set({ language: "other" })
        .where(
          inArray(
            postings.id,
            other.map((p) => p.id),
          ),
        );
      const toSkip = other
        .filter((p) => p.status === "pending" || p.status === "budget_paused")
        .map((p) => p.id);
      if (toSkip.length) {
        await deps.db
          .update(postings)
          .set({ normalizationStatus: "skipped" })
          .where(inArray(postings.id, toSkip));
        skipped += toSkip.length;
      }
    }
  }
}

/** Step 2 of §7.2: remote first (true, null, false), then newest first. */
async function selectPostings(deps: NormalizeDeps, opts: NormalizeOptions): Promise<string[]> {
  if (opts.postingId) {
    const [p] = await deps.db
      .select({ id: postings.id, language: postings.language })
      .from(postings)
      .where(eq(postings.id, opts.postingId));
    if (!p) throw new AppError("POSTING_NOT_FOUND", `No posting with id ${opts.postingId}`, 404);
    return p.language === "en" ? [p.id] : [];
  }
  const q = deps.db
    .select({ id: postings.id })
    .from(postings)
    .where(
      and(eq(postings.language, "en"), inArray(postings.normalizationStatus, ["pending", "budget_paused"])),
    )
    .orderBy(
      sql`case when ${postings.remote} is true then 0 when ${postings.remote} is null then 1 else 2 end`,
      desc(postings.firstSeenAt),
      asc(postings.id),
    );
  const rows = opts.limit !== undefined ? await q.limit(Math.max(0, opts.limit)) : await q;
  return rows.map((r) => r.id);
}

async function pendingFormQuestions(deps: NormalizeDeps, postingId: string): Promise<QuestionRow[]> {
  const rows = await deps.db
    .select({
      id: questions.id,
      textHash: questions.textHash,
      text: questions.text,
      source: questions.source,
      fieldType: questions.fieldType,
      options: questions.options,
      status: questions.status,
      method: questions.method,
      attempts: questions.attempts,
      required: postingQuestions.required,
    })
    .from(postingQuestions)
    .innerJoin(questions, eq(questions.id, postingQuestions.questionId))
    .where(
      and(
        eq(postingQuestions.postingId, postingId),
        eq(questions.source, "form"),
        eq(questions.status, "pending"),
      ),
    )
    .orderBy(asc(postingQuestions.position));
  return rows;
}

async function countPendingFormQuestions(deps: NormalizeDeps, postingId: string): Promise<number> {
  const [row] = await deps.db
    .select({ n: sql<number>`count(*)::int` })
    .from(postingQuestions)
    .innerJoin(questions, eq(questions.id, postingQuestions.questionId))
    .where(
      and(
        eq(postingQuestions.postingId, postingId),
        eq(questions.source, "form"),
        eq(questions.status, "pending"),
      ),
    );
  return row?.n ?? 0;
}

class BudgetStop extends Error {}

export async function normalizeAll(
  deps: NormalizeDeps,
  opts: NormalizeOptions = {},
): Promise<NormalizeStats> {
  const clock = () => (deps.now ?? (() => new Date()))().getTime();
  const started = clock();
  // Validated before anything else: an invalid overrides.json fails the run before any LLM call (§7.8).
  const overrides = deps.overrides ? parseOverrides(deps.overrides) : loadOverrides();
  const threshold = await deps.settings.get("llm.confidence_threshold");
  const escalate = await deps.settings.get("llm.escalate");
  const concurrency = Math.max(1, Math.floor((await deps.settings.get("llm.concurrency")) || 1));
  const maxMinutes = opts.maxMinutes ?? (await deps.settings.get("normalize.max_minutes"));
  const deadline = started + maxMinutes * 60_000;

  const llm = limitedClient(deps.llm, { concurrency, ...(deps.jobRunId ? { jobRunId: deps.jobRunId } : {}) });
  const run: NormalizeDeps = { ...deps, llm, overrides };
  const counters = emptyCounters();
  const qctx: DecideContext = decideContext(run, threshold, overrides, escalate);
  const ectx: ExtractContext = {
    llm,
    threshold,
    escalate,
    ...(deps.jobRunId ? { jobRunId: deps.jobRunId } : {}),
  };

  const questionsReset = opts.reclassify ? await resetForReclassify(run) : 0;
  const ov = await applyOverrides(run, overrides);
  counters.questionsOverride += ov.applied;
  const postingsSkippedLanguage = await detectLanguages(run, opts.postingId);
  const selected = await selectPostings(run, opts);

  let budgetPaused = false;
  let providerStopped = false;
  let stopReason: string | null = null;
  let timeLimitHit = false;
  let postingsDone = 0;
  let postingsFailed = 0;
  const finished = new Set<string>();
  // One classification per question per run, however many postings share it.
  const inFlight = new Map<string, Promise<unknown>>();

  const classifyOnce = (q: QuestionRow) => {
    let p = inFlight.get(q.id);
    if (!p) {
      p = classifyQuestion(run, q, { context: qctx, counters });
      inFlight.set(q.id, p);
    }
    return p;
  };

  const processPosting = async (postingId: string) => {
    for (const q of await pendingFormQuestions(run, postingId)) {
      if (budgetPaused) throw new BudgetStop();
      await classifyOnce(q);
    }
    if (budgetPaused) throw new BudgetStop();
    const [p] = await run.db
      .select({
        id: postings.id,
        descriptionText: postings.descriptionText,
        attempts: postings.normalizationAttempts,
        attemptedAt: postings.normalizationAttemptedAt,
        lastChangedAt: postings.lastChangedAt,
      })
      .from(postings)
      .where(eq(postings.id, postingId));
    if (!p) return;
    const d = await extractDescription(run, p, { context: ectx, counters });
    const stillPending = (await countPendingFormQuestions(run, postingId)) > 0;
    if (d.kind === "failed") {
      // Failures counted before Spec 01 last changed the posting belong to the old content: start again (§14).
      const stale = p.attemptedAt === null || p.lastChangedAt.getTime() > p.attemptedAt.getTime();
      const attempts = (stale ? 0 : p.attempts) + 1;
      const failed = attempts >= MAX_EXTRACTION_ATTEMPTS;
      await run.db
        .update(postings)
        .set({
          normalizationAttempts: attempts,
          normalizationAttemptedAt: new Date(clock()),
          normalizationStatus: failed ? "failed" : "pending",
        })
        .where(eq(postings.id, postingId));
      if (failed) postingsFailed++;
    } else {
      await run.db
        .update(postings)
        .set({
          normalizationAttempts: 0,
          normalizationAttemptedAt: null,
          normalizationStatus: stillPending ? "pending" : "done",
        })
        .where(eq(postings.id, postingId));
      if (!stillPending) postingsDone++;
    }
    finished.add(postingId);
  };

  const queue = [...selected];
  const worker = async () => {
    for (;;) {
      if (budgetPaused) return;
      if (clock() >= deadline) {
        if (queue.length > 0) timeLimitHit = true;
        return;
      }
      const id = queue.shift();
      if (!id) return;
      try {
        await processPosting(id);
      } catch (err) {
        if (err instanceof BudgetStop) return;
        if (isRunStop(err)) {
          if (!budgetPaused) {
            if (isBudgetStop(err)) stopReason = `LLM budget: ${truncate(errorMessage(err), 160)}`;
            else {
              providerStopped = true;
              stopReason = `LLM provider: ${llm.stopped() ?? truncate(errorMessage(err), 160)}`;
            }
            deps.log.warn("normalize stopped early; pausing the rest of the run", { reason: stopReason });
          }
          budgetPaused = true;
          return;
        }
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, selected.length)) }, worker));

  if (budgetPaused) {
    const rest = selected.filter((id) => !finished.has(id));
    for (let i = 0; i < rest.length; i += 1000) {
      await run.db
        .update(postings)
        .set({ normalizationStatus: "budget_paused" })
        .where(inArray(postings.id, rest.slice(i, i + 1000)));
    }
  }

  let llmCalls = llm.calls();
  let llmCostUsd = 0;
  if (deps.jobRunId) {
    const [u] = await run.db
      .select({ n: sql<number>`count(*)::int`, cost: sql<string>`coalesce(sum(${llmUsage.costUsd}), 0)` })
      .from(llmUsage)
      .where(eq(llmUsage.jobRunId, deps.jobRunId));
    llmCalls = u?.n ?? llmCalls;
    llmCostUsd = Number(u?.cost ?? 0);
  }

  return {
    postingsSelected: selected.length,
    postingsDone,
    postingsSkippedLanguage,
    postingsFailed,
    ...withoutMappingErrors(counters),
    topMappingErrors: topMappingErrors(counters)
      .map((e) => `${e.count}× ${e.error}`)
      .join("; "),
    llmCalls,
    llmCostUsd: Math.round(llmCostUsd * 1e6) / 1e6,
    budgetPaused,
    providerStopped,
    stopReason: stopReason ?? (timeLimitHit ? `time limit of ${maxMinutes} minutes reached` : null),
    timeLimitHit,
    durationMs: clock() - started,
    questionsReset,
    overridesRemoved: ov.removed,
  };
}

export interface NeedsReviewItem {
  questionId: string;
  source: "form" | "description";
  text: string;
  textHash: string;
  /** Short rendering of the stored best guess, e.g. "location: US; sponsorship: not stated". */
  guess: string;
}

/** Renders a condition list in a few words for humans. */
export function describeConditions(conditions: Condition[] | null): string {
  if (!conditions || conditions.length === 0) return "—";
  return conditions
    .map((c) => {
      switch (c.type) {
        case "work_authorization":
          return `work authorization: ${c.countries.join("/")} (${c.mode})`;
        case "sponsorship":
          return `sponsorship: ${c.sponsorshipAvailable === null ? "not stated" : c.sponsorshipAvailable ? "offered" : "not offered"}`;
        case "location":
          return `location: ${[...c.allowedCountries, ...c.allowedRegions, ...c.allowedSubdivisions].join("/") || "?"}${
            c.excludedCountries.length ? ` excl. ${c.excludedCountries.join("/")}` : ""
          }`;
        case "timezone":
          return `timezone: ${c.timezones.join("/") || "window"}`;
        case "onsite":
          return `onsite: ${c.mode}${c.locations.length ? ` (${c.locations.join(", ")})` : ""}`;
        case "min_experience":
          return `experience: ${c.years}y${c.skill ? ` ${c.skill}` : ""}`;
        case "degree":
          return `degree: ${c.minLevel}`;
        case "certification":
          return `certification: ${c.names.join(", ")}`;
        case "clearance":
          return `clearance: ${c.level} (${c.country})`;
        case "salary":
          return "salary";
        case "start_date":
          return `start within ${c.maxNoticeDays}d`;
        case "language":
          return `language: ${c.language}${c.minLevel ? ` ${c.minLevel}` : ""}`;
        case "other_required":
          return `required answer: ${c.requiredAnswer}`;
      }
      return "?";
    })
    .join("; ");
}

/** Up to `limit` questions awaiting a human decision, for the run summary (§7.8). */
export async function listNeedsReview(
  deps: Pick<NormalizeDeps, "db">,
  limit = 50,
): Promise<NeedsReviewItem[]> {
  const rows = await deps.db
    .select({
      id: questions.id,
      source: questions.source,
      text: questions.text,
      textHash: questions.textHash,
      conditions: questions.conditions,
    })
    .from(questions)
    .where(eq(questions.status, "needs_review"))
    .orderBy(asc(questions.createdAt), asc(questions.id))
    .limit(limit);
  return rows.map((r) => ({
    questionId: r.id,
    source: r.source,
    text: r.text,
    textHash: r.textHash,
    guess: describeConditions(r.conditions),
  }));
}

export { DESCRIPTION_PROMPT_VERSION, QUESTION_PROMPT_VERSION };
