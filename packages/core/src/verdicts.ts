import { z } from "zod";
import { ConditionSource, KnockoutType, VerdictResult } from "./enums";

export const QuestionVerdict = z.object({
  questionId: z.uuid(),
  /** null = the question is not one of the knockout types. */
  knockoutType: KnockoutType.nullable(),
  result: VerdictResult,
  /** Short code, e.g. "AUTH_COUNTRY_MISSING", "LOW_CONFIDENCE". */
  reason: z.string(),
  source: ConditionSource,
  sourceText: z.string(),
});
export type QuestionVerdict = z.infer<typeof QuestionVerdict>;

export const PostingSummary = z.object({
  result: VerdictResult,
  counts: z.object({
    pass: z.number().int(),
    likelyKnockout: z.number().int(),
    unknown: z.number().int(),
  }),
});
export type PostingSummary = z.infer<typeof PostingSummary>;

/**
 * Posting-level summary (Spec 00 §5.3):
 * 1. any likely knockout → likely_knockout
 * 2. at least one verdict and all pass → pass
 * 3. otherwise (including zero verdicts) → unknown
 */
export function summarizePosting(verdicts: readonly QuestionVerdict[]): PostingSummary {
  const counts = { pass: 0, likelyKnockout: 0, unknown: 0 };
  for (const v of verdicts) {
    if (v.result === "pass") counts.pass++;
    else if (v.result === "likely_knockout") counts.likelyKnockout++;
    else counts.unknown++;
  }
  let result: VerdictResult = "unknown";
  if (counts.likelyKnockout > 0) result = "likely_knockout";
  else if (verdicts.length > 0 && counts.pass === verdicts.length) result = "pass";
  return { result, counts };
}
