/**
 * Human decisions (Spec 02 §5.6, §7.8, Q11). `overrides.json` is changed only through pull requests, validated when
 * `normalize` starts (an invalid file fails the run before any LLM call), applied before the skip list and the
 * LLM, and re-applied every run to questions whose stored method is not `override`.
 *
 * The file is a static JSON import, so this module has no Node-only import and runs on Workers (§10).
 */
import { AppError, Condition, ConditionSource } from "@qualifly/core";
import { z } from "zod";
import overridesFile from "../overrides.json" with { type: "json" };

export const Override = z.object({
  textHash: z.string().min(1),
  source: ConditionSource,
  /** For humans reading the file. */
  text: z.string(),
  isScreening: z.boolean(),
  /** Final, core format. */
  conditions: z.array(Condition),
  note: z.string(),
  decidedAt: z.iso.date(),
});
export type Override = z.infer<typeof Override>;

/** Validates the whole file; throws CONFIG_INVALID listing the problems. Duplicate (textHash, source) is invalid. */
export function parseOverrides(data: unknown): Override[] {
  const parsed = z.array(Override).safeParse(data);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 10)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new AppError("CONFIG_INVALID", `overrides.json is invalid:\n  ${problems.join("\n  ")}`, 500, {
      problems,
    });
  }
  const seen = new Set<string>();
  for (const o of parsed.data) {
    const key = `${o.source}:${o.textHash}`;
    if (seen.has(key)) throw new AppError("CONFIG_INVALID", `overrides.json has two entries for ${key}`, 500);
    seen.add(key);
    if (!o.isScreening && o.conditions.length > 0)
      throw new AppError("CONFIG_INVALID", `overrides.json: ${key} is not screening but has conditions`, 500);
  }
  return parsed.data;
}

/** The checked-in overrides, validated. */
export function loadOverrides(): Override[] {
  return parseOverrides(overridesFile);
}

export function overrideKey(textHash: string, source: ConditionSource): string {
  return `${source}:${textHash}`;
}

export function indexOverrides(overrides: Override[]): Map<string, Override> {
  return new Map(overrides.map((o) => [overrideKey(o.textHash, o.source), o]));
}

/** The override's conditions for one stored question: source and sourceText from the row, confidence 1. */
export function overrideConditions(o: Override, sourceText: string): Condition[] {
  const text = sourceText.replace(/\s+/g, " ").trim();
  return o.conditions.map((c) => {
    const base = { ...c, source: o.source, sourceText: text, confidence: 1 };
    return Condition.parse(c.type === "other_required" ? { ...base, questionText: text } : base);
  });
}
