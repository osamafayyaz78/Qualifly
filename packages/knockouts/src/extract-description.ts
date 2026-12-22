/**
 * Extracting hard requirements from a description (Spec 02 §7.5, Q3, Q4, Q8): code pre-filter → Haiku on the kept
 * sentences → exact-quote, strength, place-in-sentence and mapping checks → low-confidence sentences re-sent one at a
 * time to Sonnet → stored as de-duplicated `questions` rows with source `description`, keyed by the whole kept
 * sentence (D35) so a short quote ("This role is remote") can never carry another posting's conditions.
 *
 * `decideDescription` needs no database (the evals replay it); `extractDescription` stores the result.
 */
import { type Condition, KNOCKOUT_TAXONOMY_VERSION, newId } from "@qualifly/core";
import { and, eq, inArray, postingQuestions, questions, sql } from "@qualifly/db";
import type { LlmClient } from "@qualifly/platform";
import { mapConditions } from "./map-conditions";
import { collapseWhitespace, findQuote, normalizeQuote, prefilter } from "./prefilter";
import {
  DESCRIPTION_SYSTEM_PROMPT,
  PROMPT_VERSION,
  renderDescriptionPrompt,
  renderSentencePrompt,
} from "./prompts/description";
import { type RawCondition, RawDescriptionResult, type RawRequirement } from "./raw-schema";
import {
  type Counters,
  countMappingError,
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
  /** D44: re-send a below-threshold sentence to the large model; otherwise it is stored as needs_review. */
  escalate?: boolean;
  jobRunId?: string;
}

export interface RequirementDecision extends ItemDecision {
  /** The row's text and key: the whole kept sentence containing the quote, whitespace-collapsed (D35). */
  text: string;
  /** The kept sentence as split by the pre-filter. */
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
  /** The mapping error of each failed item, for the run's stats. */
  mappingErrors: string[];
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
      /** The whole kept sentence, whitespace-collapsed: the row's text and key (D35). */
      text: string;
      sentence: string;
      conditions: Condition[];
      confidence: number;
    }
  | { kind: "quote_rejected" | "preferred" | "place_not_in_sentence" }
  | { kind: "mapping"; error: string };

/** Place strings the model wrote; each must appear in the sentence (D35), so a quote can't carry another's places. */
function placeStrings(raw: RawCondition[]): string[] {
  const out: string[] = [];
  for (const c of raw) {
    if (c.type === "work_authorization") out.push(...c.countries);
    else if (c.type === "location")
      out.push(
        ...c.allowed.countries,
        ...c.allowed.regions,
        ...c.allowed.subdivisions,
        ...c.excludedCountries,
      );
    else if (c.type === "clearance") out.push(c.country);
  }
  return out;
}

/** Case-insensitive match of `needle` as whole words ("US" is not found in "must"). */
function containsWord(haystack: string, needle: string): boolean {
  const n = normalizeQuote(needle).toLowerCase();
  if (!n) return false;
  const h = normalizeQuote(haystack).toLowerCase();
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "u").test(h);
}

function check(r: RawRequirement, kept: string[], ctx: ExtractContext): Checked {
  // D45: the model names the sentence by its number; an exact quote (the older form) is still accepted.
  const sentence = r.sentence !== undefined ? (kept[r.sentence - 1] ?? null) : findQuote(r.quote ?? "", kept);
  if (!sentence) return { kind: "quote_rejected" };
  if (r.strength === "preferred") return { kind: "preferred" };
  const text = collapseWhitespace(sentence);
  if (placeStrings(r.conditions).some((p) => !containsWord(text, p)))
    return { kind: "place_not_in_sentence" };
  const mapped = mapConditions(r.conditions, {
    source: "description",
    sourceText: text,
    confidence: r.confidence,
    threshold: ctx.threshold,
  });
  if (!mapped.ok) return { kind: "mapping", error: mapped.error };
  return { kind: "ok", text, sentence, conditions: mapped.conditions, confidence: mapped.confidence };
}

function tally(out: DescriptionDecision, c: Checked): void {
  if (c.kind === "quote_rejected" || c.kind === "place_not_in_sentence") out.quoteRejected++;
  else if (c.kind === "preferred") out.droppedPreferred++;
  else if (c.kind === "mapping") {
    out.mappingFailures++;
    out.mappingErrors.push(c.error);
  }
}

/** Conditions of several valid items of one sentence, without exact duplicates; the lowest confidence wins. */
function merge(items: Array<Extract<Checked, { kind: "ok" }>>): {
  conditions: Condition[];
  confidence: number;
} {
  const confidence = Math.min(...items.map((i) => i.confidence));
  const seen = new Set<string>();
  const conditions: Condition[] = [];
  for (const c of items.flatMap((i) => i.conditions)) {
    const withConf = { ...c, confidence };
    const key = JSON.stringify({ ...withConf, confidence: 0 });
    if (seen.has(key)) continue;
    seen.add(key);
    conditions.push(withConf);
  }
  return { conditions, confidence };
}

function requirement(
  text: string,
  sentence: string,
  merged: { conditions: Condition[]; confidence: number },
  model: string,
  status: RequirementDecision["status"],
  method: "llm_small" | "llm_large",
  escalated: boolean,
  note: string | null = null,
): RequirementDecision {
  return {
    text,
    sentence,
    status,
    method,
    escalated,
    isScreening: true,
    conditions: merged.conditions,
    confidence: merged.confidence,
    model,
    promptVersion: PROMPT_VERSION,
    error: null,
    note,
  };
}

/** The extraction decision for one description. Throws only budget/run stops and unexpected errors. */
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
    mappingErrors: [],
    escalated: 0,
    llmCalls: 0,
    error: null,
  };
  if (sentences.length === 0) return out;

  out.llmCalls++;
  const first = await call(ctx, "small", renderDescriptionPrompt(sentences));
  if (!first.ok) return { ...out, kind: "failed", error: first.error };
  out.kind = "extracted";

  // Group valid items by their whole sentence (D35): one row per sentence, in the order the model returned them.
  const bySentence = new Map<string, Array<Extract<Checked, { kind: "ok" }>>>();
  for (const r of first.value.requirements) {
    const c = check(r, sentences, ctx);
    tally(out, c);
    if (c.kind !== "ok") continue;
    const group = bySentence.get(c.text) ?? [];
    group.push(c);
    bySentence.set(c.text, group);
  }

  for (const [text, items] of bySentence) {
    const sentence = (items[0] as Extract<Checked, { kind: "ok" }>).sentence;
    const merged = merge(items);
    if (merged.confidence >= ctx.threshold) {
      out.requirements.push(
        requirement(text, sentence, merged, first.model, "classified", "llm_small", false),
      );
      continue;
    }
    if (!ctx.escalate) {
      out.requirements.push(
        requirement(text, sentence, merged, first.model, "needs_review", "llm_small", false),
      );
      continue;
    }
    // Step 4: re-send this one sentence to Sonnet; every valid item it returns for the sentence is kept.
    out.escalated++;
    out.llmCalls++;
    const second = await call(ctx, "large", renderSentencePrompt(sentence));
    if (!second.ok) {
      out.requirements.push(
        requirement(
          text,
          sentence,
          merged,
          first.model,
          "needs_review",
          "llm_small",
          true,
          truncate(`escalation failed: ${second.error}`),
        ),
      );
      continue;
    }
    const valid: Array<Extract<Checked, { kind: "ok" }>> = [];
    let sawPreferred = false;
    for (const r2 of second.value.requirements) {
      const c2 = check(r2, [sentence], ctx);
      if (c2.kind === "ok") valid.push(c2);
      else {
        if (c2.kind === "preferred") sawPreferred = true;
        tally(out, c2);
      }
    }
    if (valid.length === 0) {
      // Sonnet found no required item in the sentence (or only a preferred one): it is not stored.
      if (sawPreferred || second.value.requirements.length === 0) continue;
      out.requirements.push(
        requirement(text, sentence, merged, first.model, "needs_review", "llm_small", true),
      );
      continue;
    }
    const m2 = merge(valid);
    out.requirements.push(
      requirement(
        text,
        sentence,
        m2,
        second.model,
        m2.confidence >= ctx.threshold ? "classified" : "needs_review",
        "llm_large",
        true,
      ),
    );
  }
  return out;
}

/** sha256 hex of "description\n" + the lower-cased, whitespace-collapsed sentence (§6.3, D35). */
export function descriptionTextHash(sentence: string): Promise<string> {
  return sha256Hex(`description\n${collapseWhitespace(sentence).toLowerCase()}`);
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
  c.requirementsEscalated += d.escalated;
  c.quoteRejected += d.quoteRejected;
  c.mappingFailures += d.mappingFailures;
  for (const e of d.mappingErrors) countMappingError(c, e);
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
