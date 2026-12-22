/**
 * Classifying one form question (Spec 02 §7.4, Q5): override → skip list → Haiku → Sonnet → needs_review.
 * `decideQuestion` makes the decision without touching the database (the evals replay it on recorded responses);
 * `classifyQuestion` also applies the attempts rule and stores the result.
 */
import type { Condition } from "@qualifly/core";
import { eq, questions } from "@qualifly/db";
import type { LlmClient } from "@qualifly/platform";
import { mapQuestionResult } from "./map-conditions";
import { indexOverrides, loadOverrides, type Override, overrideConditions, overrideKey } from "./overrides";
import { PROMPT_VERSION, QUESTION_SYSTEM_PROMPT, renderQuestionPrompt } from "./prompts/question";
import { RawQuestionResult } from "./raw-schema";
import { matchSkipList } from "./skip-list";
import {
  type Counters,
  countMappingError,
  errorMessage,
  type ItemDecision,
  isBudgetStop,
  isCallFailure,
  type NormalizeDeps,
  type QuestionRow,
  truncate,
} from "./types";

/** Failed runs before a question goes to review (§7.4 step 7, Q20). */
export const MAX_ATTEMPTS = 3;

export interface DecideContext {
  llm: LlmClient;
  threshold: number;
  /** D44: escalate below-threshold answers to the large model; otherwise they go to needs_review. */
  escalate?: boolean;
  overrides: Map<string, Override>;
  jobRunId?: string;
}

export interface QuestionDecision extends ItemDecision {
  /** The skip pattern id when the skip list matched. */
  skipRule: string | null;
  /** Sonnet was called. */
  escalated: boolean;
  mappingFailure: boolean;
  llmCalls: number;
  /** Haiku's mapped answer, whatever happened next; the evals calibrate the threshold on it (§8.2). */
  firstPass: { confidence: number; conditions: Condition[] } | null;
}

export interface QuestionOutcome extends QuestionDecision {
  questionId: string;
  /** Attempts after this run. */
  attempts: number;
}

const base = (): Omit<QuestionDecision, "status"> => ({
  method: null,
  isScreening: null,
  conditions: null,
  confidence: null,
  model: null,
  promptVersion: null,
  error: null,
  note: null,
  skipRule: null,
  escalated: false,
  mappingFailure: false,
  llmCalls: 0,
  firstPass: null,
});

type Attempt =
  | {
      ok: true;
      conditions: Condition[];
      confidence: number;
      isScreening: boolean;
      model: string;
      note: string | null;
    }
  | { ok: false; error: string; mapping: boolean };

async function callModel(ctx: DecideContext, q: QuestionRow, tier: "small" | "large"): Promise<Attempt> {
  let res: { value: RawQuestionResult; model: string };
  try {
    res = await ctx.llm.completeJsonWithMeta({
      purpose: tier === "small" ? "classify_question" : "classify_question_large",
      model: tier,
      system: QUESTION_SYSTEM_PROMPT,
      prompt: renderQuestionPrompt({
        text: q.text,
        required: q.required ?? null,
        fieldType: q.fieldType,
        options: q.options?.map((o) => o.label) ?? null,
      }),
      schema: RawQuestionResult,
      // 1,200: 600 cut off replies that listed 50 states or every time zone (live eval, 20 Dec 2026).
      maxOutputTokens: 1200,
      cacheSystem: true,
      ...(ctx.jobRunId ? { jobRunId: ctx.jobRunId } : {}),
    });
  } catch (err) {
    if (isBudgetStop(err) || !isCallFailure(err)) throw err;
    return { ok: false, error: truncate(errorMessage(err)), mapping: false };
  }
  const mapped = mapQuestionResult(res.value, { sourceText: q.text, threshold: ctx.threshold });
  if (!mapped.ok) return { ok: false, error: truncate(`mapping: ${mapped.error}`), mapping: true };
  return {
    ok: true,
    conditions: mapped.conditions,
    confidence: mapped.confidence,
    isScreening: res.value.isScreening,
    model: res.model,
    note: res.value.note ? truncate(res.value.note) : null,
  };
}

/** The decision for one question. Throws only LLM_BUDGET_EXHAUSTED / LLM_PAUSED and unexpected errors. */
export async function decideQuestion(ctx: DecideContext, q: QuestionRow): Promise<QuestionDecision> {
  // 1. Override.
  const o = ctx.overrides.get(overrideKey(q.textHash, q.source));
  if (o) {
    return {
      ...base(),
      status: "classified",
      method: "override",
      isScreening: o.isScreening,
      conditions: overrideConditions(o, q.text),
      confidence: 1,
      note: truncate(o.note),
    };
  }
  // 2. Skip list.
  const skip = matchSkipList({
    text: q.text,
    fieldType: q.fieldType as Parameters<typeof matchSkipList>[0]["fieldType"],
  });
  if (skip) {
    return {
      ...base(),
      status: "classified",
      method: "skip_rule",
      isScreening: false,
      conditions: [],
      confidence: 1,
      skipRule: skip,
    };
  }
  // 3–5. Haiku.
  const out: QuestionDecision = { ...base(), status: "pending", promptVersion: PROMPT_VERSION };
  out.llmCalls++;
  const small = await callModel(ctx, q, "small");
  if (!small.ok) return { ...out, error: small.error, mappingFailure: small.mapping };
  out.firstPass = { confidence: small.confidence, conditions: small.conditions };
  if (small.confidence >= ctx.threshold) {
    return { ...out, ...accepted(small), status: "classified", method: "llm_small" };
  }
  // 6. Sonnet, same prompt, only when escalation is on (D44); otherwise Haiku's answer waits for review.
  if (!ctx.escalate) return { ...out, ...accepted(small), status: "needs_review", method: "llm_small" };
  out.escalated = true;
  out.llmCalls++;
  const large = await callModel(ctx, q, "large");
  if (!large.ok) return { ...out, error: large.error, mappingFailure: large.mapping };
  return {
    ...out,
    ...accepted(large),
    status: large.confidence >= ctx.threshold ? "classified" : "needs_review",
    method: "llm_large",
  };
}

function accepted(a: Extract<Attempt, { ok: true }>) {
  return {
    conditions: a.conditions,
    confidence: a.confidence,
    isScreening: a.isScreening,
    model: a.model,
    note: a.note,
  };
}

export function decideContext(
  deps: Pick<NormalizeDeps, "llm" | "jobRunId">,
  threshold: number,
  overrides: Override[],
  escalate = false,
): DecideContext {
  return {
    llm: deps.llm,
    threshold,
    escalate,
    overrides: indexOverrides(overrides),
    ...(deps.jobRunId ? { jobRunId: deps.jobRunId } : {}),
  };
}

/** Adds one outcome to the run counters. */
export function countQuestion(c: Counters, o: QuestionOutcome): void {
  if (o.method === "skip_rule") c.questionsSkipRule++;
  else if (o.method === "override") c.questionsOverride++;
  else if (o.status === "classified") c.questionsClassified++;
  if (o.escalated) c.questionsEscalated++;
  if (o.status === "needs_review") c.questionsNeedsReview++;
  if (o.error) c.questionsFailedAttempts++;
  if (o.mappingFailure) {
    c.mappingFailures++;
    countMappingError(c, o.error);
  }
}

/**
 * Classifies and stores one question (Spec 02 §5.4). A failed call leaves it `pending` with `attempts + 1`;
 * the third failed run sends it to `needs_review`.
 */
export async function classifyQuestion(
  deps: NormalizeDeps,
  q: QuestionRow,
  opts: { context?: DecideContext; counters?: Counters } = {},
): Promise<QuestionOutcome> {
  const ctx =
    opts.context ??
    decideContext(
      deps,
      await deps.settings.get("llm.confidence_threshold"),
      deps.overrides ?? loadOverrides(),
    );
  const d = await decideQuestion(ctx, q);
  const now = deps.now?.() ?? new Date();
  let attempts = q.attempts;
  let status = d.status;
  let method = d.method;
  if (d.error) {
    attempts += 1;
    if (attempts >= MAX_ATTEMPTS) {
      status = "needs_review";
      method = "failed_attempts";
    }
  }
  const outcome: QuestionOutcome = { ...d, status, method, questionId: q.id, attempts };

  await deps.db
    .update(questions)
    .set(
      d.error
        ? {
            status,
            attempts,
            lastError: d.error,
            ...(status === "needs_review"
              ? { classifiedAt: now, promptVersion: d.promptVersion, method }
              : {}),
          }
        : {
            status,
            method: d.method,
            conditions: d.conditions,
            knockoutType: d.conditions?.[0]?.type ?? null,
            confidence: d.confidence,
            model: d.model,
            promptVersion: d.promptVersion,
            classifiedAt: now,
            attempts,
            lastError: null,
          },
    )
    .where(eq(questions.id, q.id));

  if (opts.counters) countQuestion(opts.counters, outcome);
  if (d.error)
    deps.log.warn("question classification failed", { questionId: q.id, attempts, error: d.error });
  return outcome;
}
