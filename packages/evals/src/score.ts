/**
 * Scoring and the accuracy gate (Spec 02 §8.2, Q16, Q17). Pure functions: the runner feeds them predictions.
 */
import type { Condition, KnockoutType } from "@qualifly/core";
import { detectLanguage, matchSkipList, normalizeQuote, prefilter } from "@qualifly/knockouts";
import { itTrack } from "@qualifly/sources";
import type { GoldCondition, GoldDescription, GoldQuestion, GoldTitle, LanguageItem } from "./data";

export const GATE = {
  typeAccuracy: 0.9,
  perTypeAccuracy: 0.8,
  /** Types with fewer gold items are reported, not gated. */
  perTypeMinItems: 15,
  keyFields: 0.85,
  prefilterRecall: 0.95,
  language: 0.95,
} as const;

type Typed = { type: string };

/** The sorted, de-duplicated condition types of an item. */
export function typeSet(conditions: readonly Typed[] | null | undefined): string[] {
  return [...new Set((conditions ?? []).map((c) => c.type))].sort();
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

const ratio = (num: number, den: number) => (den === 0 ? null : num / den);

// ---------------------------------------------------------------------------------------------------------------
// Form questions

export interface QuestionPrediction {
  id: string;
  gold: GoldQuestion;
  /** null when classification failed (no prediction at all). */
  conditions: Condition[] | null;
  confidence: number | null;
  status: "classified" | "needs_review" | "pending";
  method: string | null;
  error?: string | null;
  /** Haiku's first-pass answer (LLM items only), for calibration. */
  firstPass?: { confidence: number; conditions: Condition[] } | null;
}

/** Key fields compared for one pair of conditions of the same type (§8.2). */
export function compareKeyFields(
  gold: GoldCondition,
  pred: Condition,
): { compared: number; matched: number; fields: string[] } {
  const checks: Array<[string, boolean]> = [];
  const set = (name: string, a: readonly string[], b: readonly string[]) =>
    checks.push([name, sameSet(a, b)]);
  const eq = (name: string, a: unknown, b: unknown) => checks.push([name, a === b]);
  if (gold.type !== pred.type) return { compared: 0, matched: 0, fields: [] };
  switch (gold.type) {
    case "work_authorization": {
      const p = pred as Extract<Condition, { type: "work_authorization" }>;
      set("countries", gold.countries, p.countries);
      eq("mode", gold.mode, p.mode);
      break;
    }
    case "sponsorship":
      eq(
        "sponsorshipAvailable",
        gold.sponsorshipAvailable,
        (pred as Extract<Condition, { type: "sponsorship" }>).sponsorshipAvailable,
      );
      break;
    case "location": {
      const p = pred as Extract<Condition, { type: "location" }>;
      set("allowedCountries", gold.allowedCountries, p.allowedCountries);
      set("allowedRegions", gold.allowedRegions, p.allowedRegions);
      set("allowedSubdivisions", gold.allowedSubdivisions, p.allowedSubdivisions);
      break;
    }
    case "min_experience":
      eq("years", gold.years, (pred as Extract<Condition, { type: "min_experience" }>).years);
      break;
    case "degree":
      eq("minLevel", gold.minLevel, (pred as Extract<Condition, { type: "degree" }>).minLevel);
      break;
    case "language": {
      const p = pred as Extract<Condition, { type: "language" }>;
      eq("language", gold.language, p.language);
      eq("languageLevel", gold.minLevel, p.minLevel);
      break;
    }
    case "clearance":
      eq("clearanceCountry", gold.country, (pred as Extract<Condition, { type: "clearance" }>).country);
      break;
    case "onsite":
      eq("onsiteMode", gold.mode, (pred as Extract<Condition, { type: "onsite" }>).mode);
      break;
    case "other_required":
      eq(
        "requiredAnswer",
        gold.requiredAnswer,
        (pred as Extract<Condition, { type: "other_required" }>).requiredAnswer,
      );
      break;
    default:
      break;
  }
  return {
    compared: checks.length,
    matched: checks.filter(([, ok]) => ok).length,
    fields: checks.filter(([, ok]) => !ok).map(([n]) => n),
  };
}

export interface QuestionScores {
  n: number;
  correct: number;
  accuracy: number | null;
  perType: Record<string, { n: number; correct: number; accuracy: number | null; gated: boolean }>;
  keyFields: { compared: number; matched: number; accuracy: number | null };
  statuses: Record<"classified" | "needs_review" | "pending", number>;
  /** Distinct error messages of failed items, most frequent first (provider errors show here). */
  failures: Array<{ error: string; count: number }>;
  mistakes: Array<{
    id: string;
    text: string;
    gold: string[];
    predicted: string[] | null;
    fields?: string[];
  }>;
}

/**
 * Type accuracy: an item is correct when its set of condition types equals the gold set (both empty is correct).
 * A failed item (no prediction) is always wrong. The stored best guess counts, also for `needs_review` items.
 */
export function scoreQuestions(preds: QuestionPrediction[]): QuestionScores {
  const perType: QuestionScores["perType"] = {};
  const statuses = { classified: 0, needs_review: 0, pending: 0 };
  const mistakes: QuestionScores["mistakes"] = [];
  const failureCounts = new Map<string, number>();
  let correct = 0;
  let compared = 0;
  let matched = 0;
  for (const p of preds) {
    statuses[p.status]++;
    if (p.error) {
      const key = p.error.replace(/\s*\(?request_id:\s*\S+/g, "").trim();
      failureCounts.set(key, (failureCounts.get(key) ?? 0) + 1);
    }
    const gold = typeSet(p.gold.conditions);
    const predicted = p.conditions === null ? null : typeSet(p.conditions);
    const ok = predicted !== null && sameSet(gold, predicted);
    if (ok) correct++;
    for (const t of gold) {
      perType[t] ??= { n: 0, correct: 0, accuracy: null, gated: false };
      const s = perType[t];
      s.n++;
      if (ok) s.correct++;
    }
    const wrongFields: string[] = [];
    if (ok && p.conditions) {
      for (const g of p.gold.conditions) {
        const pc = p.conditions.find((c) => c.type === g.type);
        if (!pc) continue;
        const r = compareKeyFields(g, pc);
        compared += r.compared;
        matched += r.matched;
        wrongFields.push(...r.fields);
      }
    }
    if (!ok || wrongFields.length)
      mistakes.push({
        id: p.id,
        text: p.gold.text,
        gold,
        predicted,
        ...(wrongFields.length ? { fields: wrongFields } : {}),
      });
  }
  for (const s of Object.values(perType)) {
    s.accuracy = ratio(s.correct, s.n);
    s.gated = s.n >= GATE.perTypeMinItems;
  }
  return {
    n: preds.length,
    correct,
    accuracy: ratio(correct, preds.length),
    perType,
    keyFields: { compared, matched, accuracy: ratio(matched, compared) },
    statuses,
    failures: [...failureCounts]
      .map(([error, count]) => ({ error, count }))
      .sort((a, b) => b.count - a.count),
    mistakes,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Descriptions

export interface DescriptionPrediction {
  id: string;
  gold: GoldDescription;
  /** Types of the stored requirements; null when extraction failed. */
  predictedTypes: string[] | null;
}

export interface DescriptionScores {
  postings: number;
  goldTypes: number;
  predictedTypes: number;
  matchedTypes: number;
  recall: number | null;
  precision: number | null;
  failed: number;
}

/** Requirement recall and precision by type, per posting, summed over postings. */
export function scoreDescriptions(preds: DescriptionPrediction[]): DescriptionScores {
  let goldTypes = 0;
  let predictedTypes = 0;
  let matchedTypes = 0;
  let failed = 0;
  for (const p of preds) {
    const gold = typeSet(p.gold.requirements.flatMap((r) => r.conditions));
    const predicted = p.predictedTypes ? [...new Set(p.predictedTypes)] : [];
    if (p.predictedTypes === null) failed++;
    goldTypes += gold.length;
    predictedTypes += predicted.length;
    matchedTypes += gold.filter((t) => predicted.includes(t)).length;
  }
  return {
    postings: preds.length,
    goldTypes,
    predictedTypes,
    matchedTypes,
    recall: ratio(matchedTypes, goldTypes),
    precision: ratio(matchedTypes, predictedTypes),
    failed,
  };
}

export interface PrefilterScores {
  sentences: number;
  kept: number;
  recall: number | null;
  missed: Array<{ id: string; sentence: string }>;
}

/** Share of gold requirement sentences that survive the pre-filter (§8.2). Code only, no LLM. */
export function prefilterRecall(golds: Array<GoldDescription & { id: string }>): PrefilterScores {
  let sentences = 0;
  let kept = 0;
  const missed: PrefilterScores["missed"] = [];
  for (const g of golds) {
    const keptSentences = prefilter(g.descriptionText).sentences.map(normalizeQuote);
    for (const r of g.requirements) {
      sentences++;
      const s = normalizeQuote(r.sentence);
      // Kept only when one kept sentence contains the whole gold sentence (a short fragment inside it is not enough).
      if (keptSentences.some((k) => k.includes(s))) kept++;
      else missed.push({ id: g.id, sentence: r.sentence });
    }
  }
  return { sentences, kept, recall: ratio(kept, sentences), missed };
}

// ---------------------------------------------------------------------------------------------------------------
// Language, titles, skip list

export function languageAccuracy(items: Array<LanguageItem & { id: string }>) {
  const wrong = items
    .filter((i) => detectLanguage(i.text) !== i.language)
    .map((i) => ({ id: i.id, expected: i.language }));
  return {
    n: items.length,
    correct: items.length - wrong.length,
    accuracy: ratio(items.length - wrong.length, items.length),
    wrong,
  };
}

/** Precision and recall of itTrack (positive = IT) against the labeled titles. Reported only (Q14). */
export function titleScores(items: Array<GoldTitle & { id: string }>) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let trackCorrect = 0;
  const falsePositives: string[] = [];
  const falseNegatives: string[] = [];
  for (const t of items) {
    const r = itTrack(t.title);
    if (r && t.isIt) {
      tp++;
      if (r.track === t.track) trackCorrect++;
    } else if (r && !t.isIt) {
      fp++;
      falsePositives.push(t.title);
    } else if (!r && t.isIt) {
      fn++;
      falseNegatives.push(t.title);
    }
  }
  return {
    n: items.length,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    trackAccuracy: ratio(trackCorrect, tp),
    falsePositives,
    falseNegatives,
  };
}

/** Gold questions that have a condition yet match the skip list: must be none (§7.3). */
export function skipListConflicts(items: Array<GoldQuestion & { id: string }>) {
  return items
    .filter((q) => q.conditions.length > 0)
    .map((q) => ({ id: q.id, text: q.text, rule: matchSkipList({ text: q.text, fieldType: q.fieldType }) }))
    .filter((c) => c.rule !== null);
}

// ---------------------------------------------------------------------------------------------------------------
// Gate

export interface EvalScores {
  questions: QuestionScores | null;
  descriptions: DescriptionScores | null;
  /** The same scores on the rows Osama reviewed himself (D39): reported, not gated. */
  humanOnly?: { questions: QuestionScores | null; descriptions: DescriptionScores | null };
  prefilter: PrefilterScores | null;
  language: ReturnType<typeof languageAccuracy> | null;
  titles: ReturnType<typeof titleScores> | null;
  skipConflicts: ReturnType<typeof skipListConflicts>;
}

export interface GateResult {
  /** Every gated metric meets its threshold (on what was measured). */
  passed: boolean;
  /** True until every row of every set is reviewed and every set is present at its size: the result never blocks. */
  provisional: boolean;
  failures: string[];
  provisionalReasons: string[];
}

const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);

export function evaluateGate(s: EvalScores, provisionalReasons: string[]): GateResult {
  const failures: string[] = [];
  const reasons = [...provisionalReasons];
  if (!s.questions) reasons.push("form questions were not scored (no gold questions or no recordings)");
  else {
    if ((s.questions.accuracy ?? 0) < GATE.typeAccuracy)
      failures.push(`type accuracy ${pct(s.questions.accuracy)} < ${pct(GATE.typeAccuracy)}`);
    for (const [t, v] of Object.entries(s.questions.perType)) {
      if (v.gated && (v.accuracy ?? 0) < GATE.perTypeAccuracy)
        failures.push(
          `${t as KnockoutType} accuracy ${pct(v.accuracy)} < ${pct(GATE.perTypeAccuracy)} (${v.n} items)`,
        );
    }
    if (s.questions.keyFields.accuracy !== null && s.questions.keyFields.accuracy < GATE.keyFields)
      failures.push(`key fields ${pct(s.questions.keyFields.accuracy)} < ${pct(GATE.keyFields)}`);
  }
  if (!s.prefilter) reasons.push("pre-filter recall was not measured (no gold descriptions)");
  else if ((s.prefilter.recall ?? 0) < GATE.prefilterRecall)
    failures.push(`pre-filter recall ${pct(s.prefilter.recall)} < ${pct(GATE.prefilterRecall)}`);
  if (!s.language) reasons.push("language detection was not measured (no language.jsonl)");
  else if ((s.language.accuracy ?? 0) < GATE.language)
    failures.push(`language accuracy ${pct(s.language.accuracy)} < ${pct(GATE.language)}`);
  if (s.skipConflicts.length > 0)
    failures.push(`${s.skipConflicts.length} gold item(s) with a condition match the skip list`);
  return {
    passed: failures.length === 0,
    provisional: reasons.length > 0,
    failures,
    provisionalReasons: reasons,
  };
}

export { pct };
