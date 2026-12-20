/**
 * Extracting hard requirements from a description (Spec 02 §7.5, Q3, Q4, Q8): code pre-filter → Haiku on the kept
 * sentences → exact-quote, strength and mapping checks → low-confidence requirements re-sent one sentence at a time
 * to Sonnet → stored as de-duplicated `questions` rows with source `description`, linked to the posting.
 *
 * `decideDescription` needs no database (the evals replay it); `extractDescription` stores the result.
 */
import { KNOCKOUT_TAXONOMY_VERSION, newId } from "@qualifly/core";
import { and, eq, inArray, postingQuestions, questions, sql } from "@qualifly/db";
import type { LlmClient } from "@qualifly/platform";
import { mapConditions } from "./map-conditions";
import { collapseWhitespace, findQuote, prefilter } from "./prefilter";
import {
  DESCRIPTION_SYSTEM_PROMPT,
  PROMPT_VERSION,
  renderDescriptionPrompt,
  renderSentencePrompt,
} from "./prompts/description";
import { RawDescriptionResult, type RawRequirement } from "./raw-schema";
import {
  type Counters,
  errorMessage,
  type ItemDecision,
  isBudgetStop,
  isCallFailure,
  type NormalizeDeps,
  sha256Hex,
  truncate,
} from "./types";

export interface ExtractContext {
  llm: LlmClient;
  threshold: number;
  jobRunId?: string;
}

export interface RequirementDecision extends ItemDecision {
  /** The quote as stored (whitespace collapsed). */
  text: string;
  /** The kept sentence that contains the quote. */
  sentence: string;
  status: "classified" | "needs_review";
  escalated: boolean;
}

export interface DescriptionDecision {
  kind: "no_candidates" | "extracted" | "failed";
  /** Sentences kept by the pre-filter. */
  candidates: string[];
  requirements: RequirementDecision[];
  quoteRejected: number;
  droppedPreferred: number;
  mappingFailures: number;
  escalated: number;
  llmCalls: number;
  error: string | null;
}

export interface PostingRow {
  id: string;
  descriptionText: string | null;
}

export interface DescriptionOutcome extends DescriptionDecision {
  postingId: string;
  /** questions.id of each stored requirement, in description order. */
  questionIds: string[];
}

type Call = { ok: true; value: RawDescriptionResult; model: string } | { ok: false; error: string };

async function call(ctx: ExtractContext, tier: "small" | "large", prompt: string): Promise<Call> {
  try {
    const res = await ctx.llm.completeJsonWithMeta({
      purpose: tier === "small" ? "extract_description" : "extract_description_large",
      model: tier,
      system: DESCRIPTION_SYSTEM_PROMPT,
      prompt,
      schema: RawDescriptionResult,
      maxOutputTokens: tier === "small" ? 1500 : 600,
      temperature: 0,
      cacheSystem: true,
      ...(ctx.jobRunId ? { jobRunId: ctx.jobRunId } : {}),
    });
    return { ok: true, ...res };
  } catch (err) {
    if (isBudgetStop(err) || !isCallFailure(err)) throw err;
    return { ok: false, error: truncate(errorMessage(err)) };
  }
}

type Checked =
  | {
      kind: "ok";
      text: string;
      sentence: string;
      decision: Omit<RequirementDecision, "text" | "sentence" | "status" | "escalated">;
    }
  | { kind: "quote_rejected" | "preferred" }
  | { kind: "mapping"; error: string };

function check(r: RawRequirement, kept: string[], ctx: ExtractContext, model: string): Checked {
  const sentence = findQuote(r.quote, kept);
  if (!sentence) return { kind: "quote_rejected" };
  if (r.strength === "preferred") return { kind: "preferred" };
  const text = collapseWhitespace(r.quote);
  const mapped = mapConditions(r.conditions, {
    source: "description",
    sourceText: text,
    confidence: r.confidence,
    threshold: ctx.threshold,
  });
  if (!mapped.ok) return { kind: "mapping", error: mapped.error };
  return {
    kind: "ok",
    text,
    sentence,
    decision: {
      method: null,
      isScreening: true,
      conditions: mapped.conditions,
      confidence: mapped.confidence,
      model,
      promptVersion: PROMPT_VERSION,
      error: null,
      note: null,
    },
  };
}

/** The extraction decision for one description. Throws only budget stops and unexpected errors. */
export async function decideDescription(
  ctx: ExtractContext,
  descriptionText: string | null,
): Promise<DescriptionDecision> {
  const { sentences } = prefilter(descriptionText);
  const out: DescriptionDecision = {
    kind: "no_candidates",
    candidates: sentences,
    requirements: [],
    quoteRejected: 0,
    droppedPreferred: 0,
    mappingFailures: 0,
    escalated: 0,
    llmCalls: 0,
    error: null,
  };
  if (sentences.length === 0) return out;

  out.llmCalls++;
  const first = await call(ctx, "small", renderDescriptionPrompt(sentences));
  if (!first.ok) return { ...out, kind: "failed", error: first.error };
  out.kind = "extracted";

  const seen = new Set<string>();
  for (const r of first.value.requirements) {
    const c = check(r, sentences, ctx, first.model);
    if (c.kind === "quote_rejected") out.quoteRejected++;
    else if (c.kind === "preferred") out.droppedPreferred++;
    else if (c.kind === "mapping") out.mappingFailures++;
    if (c.kind !== "ok") continue;
    const key = c.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if ((c.decision.confidence ?? 0) >= ctx.threshold) {
      out.requirements.push({
        ...c.decision,
        text: c.text,
        sentence: c.sentence,
        status: "classified",
        method: "llm_small",
        escalated: false,
      });
      continue;
    }

    // Step 4: re-send this one sentence to Sonnet.
    out.escalated++;
    out.llmCalls++;
    const lowGuess: RequirementDecision = {
      ...c.decision,
      text: c.text,
      sentence: c.sentence,
      status: "needs_review",
      method: "llm_small",
      escalated: true,
    };
    const second = await call(ctx, "large", renderSentencePrompt(c.sentence));
    if (!second.ok) {
      out.requirements.push({ ...lowGuess, note: truncate(`escalation failed: ${second.error}`) });
      continue;
    }
    let best: Extract<Checked, { kind: "ok" }> | null = null;
    let sawPreferred = false;
    for (const r2 of second.value.requirements) {
      const c2 = check(r2, [c.sentence], ctx, second.model);
      if (c2.kind === "ok") {
        best = c2;
        break;
      }
      if (c2.kind === "preferred") sawPreferred = true;
      if (c2.kind === "mapping") out.mappingFailures++;
      if (c2.kind === "quote_rejected") out.quoteRejected++;
    }
    if (!best) {
      // Sonnet found no required item in the sentence: it is not stored.
      if (sawPreferred || second.value.requirements.length === 0) {
        if (sawPreferred) out.droppedPreferred++;
        continue;
      }
      out.requirements.push(lowGuess);
      continue;
    }
    // Stored under the first pass's quote, so the same sentence is one row however it was escalated.
    out.requirements.push({
      ...best.decision,
      text: c.text,
      sentence: c.sentence,
      status: (best.decision.confidence ?? 0) >= ctx.threshold ? "classified" : "needs_review",
      method: "llm_large",
      conditions: (best.decision.conditions ?? []).map((cond) =>
        cond.type === "other_required"
          ? { ...cond, sourceText: c.text, questionText: c.text }
          : { ...cond, sourceText: c.text },
      ),
      escalated: true,
    });
  }
  return out;
}

/** sha256 hex of "description\n" + lower-cased, whitespace-collapsed quote (§6.3). */
export function descriptionTextHash(quote: string): Promise<string> {
  return sha256Hex(`description\n${collapseWhitespace(quote).toLowerCase()}`);
}

/** Inserts or reuses the requirement's row; returns its id. */
async function storeRequirement(deps: NormalizeDeps, r: RequirementDecision, now: Date): Promise<string> {
  const textHash = await descriptionTextHash(r.text);
  const fields = {
    status: r.status,
    method: r.method,
    conditions: r.conditions,
    knockoutType: r.conditions?.[0]?.type ?? null,
    confidence: r.confidence,
    model: r.model,
    promptVersion: r.promptVersion,
    classifiedAt: now,
    attempts: 0,
    lastError: null,
  };
  await deps.db
    .insert(questions)
    .values({
      id: newId(),
      textHash,
      text: r.text,
      source: "description",
      fieldType: null,
      options: null,
      taxonomyVersion: KNOCKOUT_TAXONOMY_VERSION,
      ...fields,
    })
    .onConflictDoNothing({ target: [questions.textHash, questions.source, questions.taxonomyVersion] });
  const [row] = await deps.db
    .select({ id: questions.id, status: questions.status })
    .from(questions)
    .where(
      and(
        eq(questions.textHash, textHash),
        eq(questions.source, "description"),
        eq(questions.taxonomyVersion, KNOCKOUT_TAXONOMY_VERSION),
      ),
    );
  if (!row) throw new Error("description requirement row vanished after insert");
  // An existing classified or needs_review row is reused as is (§6.3); a pending one (reset by --reclassify) is
  // filled in with this extraction.
  if (row.status === "pending") await deps.db.update(questions).set(fields).where(eq(questions.id, row.id));
  return row.id;
}

/** Stores the decision: requirement rows, then the posting's description links are replaced. */
export async function storeDescriptionDecision(
  deps: NormalizeDeps,
  postingId: string,
  d: DescriptionDecision,
): Promise<string[]> {
  const now = deps.now?.() ?? new Date();
  const ids: string[] = [];
  for (const r of d.requirements) {
    const id = await storeRequirement(deps, r, now);
    if (!ids.includes(id)) ids.push(id);
  }
  // Without an interactive transaction (Workers' HTTP driver has none): delete then insert. Re-running is safe.
  await deps.db
    .delete(postingQuestions)
    .where(
      and(
        eq(postingQuestions.postingId, postingId),
        inArray(
          postingQuestions.questionId,
          sql`(select ${questions.id} from ${questions} where ${questions.source} = 'description')`,
        ),
      ),
    );
  if (ids.length > 0) {
    await deps.db
      .insert(postingQuestions)
      .values(ids.map((questionId, position) => ({ postingId, questionId, required: true, position })))
      .onConflictDoNothing();
  }
  return ids;
}

export function countDescription(c: Counters, d: DescriptionDecision, stored: number): void {
  if (d.kind === "no_candidates") c.descriptionsNoCandidates++;
  if (d.kind === "extracted") c.descriptionsExtracted++;
  c.requirementsStored += stored;
  c.requirementsDroppedPreferred += d.droppedPreferred;
  c.quoteRejected += d.quoteRejected;
  c.mappingFailures += d.mappingFailures;
}

/**
 * Extracts and stores one posting's description requirements (Spec 02 §5.4). A failed call stores nothing and
 * returns kind `failed`; normalizeAll counts the posting's failed runs.
 */
export async function extractDescription(
  deps: NormalizeDeps,
  posting: PostingRow,
  opts: { context?: ExtractContext; counters?: Counters } = {},
): Promise<DescriptionOutcome> {
  const ctx: ExtractContext = opts.context ?? {
    llm: deps.llm,
    threshold: await deps.settings.get("llm.confidence_threshold"),
    ...(deps.jobRunId ? { jobRunId: deps.jobRunId } : {}),
  };
  const d = await decideDescription(ctx, posting.descriptionText);
  const questionIds = d.kind === "failed" ? [] : await storeDescriptionDecision(deps, posting.id, d);
  if (opts.counters) countDescription(opts.counters, d, questionIds.length);
  if (d.kind === "failed")
    deps.log.warn("description extraction failed", { postingId: posting.id, error: d.error });
  return { ...d, postingId: posting.id, questionIds };
}
