/**
 * The four gold files (Spec 02 §8.1), one JSON object per line. The format is described in LABELING_GUIDE.md.
 * Blank lines and lines starting with `//` are ignored. A missing file is reported as missing, never as empty.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CertificationCondition,
  ClearanceCondition,
  DegreeCondition,
  ItTrack,
  LanguageCondition,
  LocationCondition,
  MinExperienceCondition,
  OnsiteCondition,
  OtherRequiredCondition,
  QuestionFieldType,
  SalaryCondition,
  SponsorshipCondition,
  StartDateCondition,
  TimezoneCondition,
  WorkAuthorizationCondition,
} from "@qualifly/core";
import { z } from "zod";

const meta = { source: true, sourceText: true, confidence: true } as const;

/** A core Condition without source, sourceText and confidence (and without questionText for other_required). */
export const GoldCondition = z.discriminatedUnion("type", [
  WorkAuthorizationCondition.omit(meta),
  SponsorshipCondition.omit(meta),
  LocationCondition.omit(meta),
  TimezoneCondition.omit(meta),
  OnsiteCondition.omit(meta),
  MinExperienceCondition.omit(meta),
  DegreeCondition.omit(meta),
  CertificationCondition.omit(meta),
  ClearanceCondition.omit(meta),
  SalaryCondition.omit(meta),
  StartDateCondition.omit(meta),
  LanguageCondition.omit(meta),
  OtherRequiredCondition.omit({ ...meta, questionText: true }),
]);
export type GoldCondition = z.infer<typeof GoldCondition>;

export const GoldQuestion = z.object({
  id: z.string().optional(),
  text: z.string().min(1),
  fieldType: QuestionFieldType,
  options: z.array(z.string()).nullable(),
  /** Required on the form it was taken from; null when unknown. */
  required: z.boolean().nullable().optional(),
  isScreening: z.boolean(),
  conditions: z.array(GoldCondition).max(4),
  reviewed: z.boolean().default(false),
  /** Who settled the label (D39): Osama himself, or 5 independent labeling agents in unanimous agreement. */
  reviewedBy: z.enum(["human", "consensus"]).optional(),
  note: z.string().optional(),
  /** Spec 01 text_hash, so a decision can become an override. */
  textHash: z.string().optional(),
});
export type GoldQuestion = z.infer<typeof GoldQuestion>;

export const GoldRequirement = z.object({
  /** The requirement sentence, copied exactly from descriptionText. */
  sentence: z.string().min(1),
  conditions: z.array(GoldCondition).min(1).max(4),
});

export const GoldDescription = z.object({
  id: z.string().optional(),
  ats: z.enum(["greenhouse", "lever", "ashby", "workable"]),
  company: z.string().optional(),
  title: z.string().optional(),
  postingId: z.string().optional(),
  descriptionText: z.string().min(1),
  /** Every hard requirement sentence; empty when the description states none. */
  requirements: z.array(GoldRequirement),
  reviewed: z.boolean().default(false),
  /** Who settled the label (D39): Osama himself, or 5 independent labeling agents in unanimous agreement. */
  reviewedBy: z.enum(["human", "consensus"]).optional(),
  note: z.string().optional(),
});
export type GoldDescription = z.infer<typeof GoldDescription>;

export const GoldTitle = z
  .object({
    id: z.string().optional(),
    title: z.string().min(1),
    isIt: z.boolean(),
    /** Expected track when IT; null otherwise. */
    track: ItTrack.nullable(),
    reviewed: z.boolean().default(false),
    note: z.string().optional(),
  })
  .refine((t) => t.isIt || t.track === null, { message: "a non-IT title has track null" });
export type GoldTitle = z.infer<typeof GoldTitle>;

export const LanguageItem = z.object({
  id: z.string().optional(),
  text: z.string().min(1),
  language: z.enum(["en", "other"]),
  reviewed: z.boolean().default(false),
  note: z.string().optional(),
});
export type LanguageItem = z.infer<typeof LanguageItem>;

export const GOLD_FILES = {
  questions: "gold-questions.jsonl",
  descriptions: "gold-descriptions.jsonl",
  titles: "gold-titles.jsonl",
  language: "language.jsonl",
} as const;
export type GoldSetName = keyof typeof GOLD_FILES;

/** Sizes the spec asks for (§8.1); below them the result stays provisional. */
export const MIN_SIZES: Record<GoldSetName, number> = {
  questions: 300,
  descriptions: 40,
  titles: 300,
  language: 25,
};

export interface LoadedSet<T> {
  file: string;
  /** false when the file does not exist. */
  exists: boolean;
  rows: Array<T & { id: string }>;
  /** "line N: problem". */
  errors: string[];
}

export function parseJsonl<S extends z.ZodType>(
  text: string,
  schema: S,
  prefix: string,
): { rows: Array<z.infer<S> & { id: string }>; errors: string[] } {
  const rows: Array<z.infer<S> & { id: string }> = [];
  const errors: string[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//")) return;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      errors.push(`line ${i + 1}: not valid JSON`);
      return;
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      errors.push(`line ${i + 1}: ${issue?.path.join(".") || "(row)"}: ${issue?.message ?? "invalid"}`);
      return;
    }
    const row = parsed.data as z.infer<S> & { id?: string };
    rows.push({ ...row, id: row.id ?? `${prefix}-${i + 1}` });
  });
  return { rows, errors };
}

export function loadSet<S extends z.ZodType>(
  dir: string,
  file: string,
  schema: S,
  prefix: string,
): LoadedSet<z.infer<S>> {
  const path = join(dir, file);
  if (!existsSync(path)) return { file, exists: false, rows: [], errors: [] };
  const { rows, errors } = parseJsonl(readFileSync(path, "utf8"), schema, prefix);
  return { file, exists: true, rows, errors };
}

export interface GoldSets {
  questions: LoadedSet<GoldQuestion>;
  descriptions: LoadedSet<GoldDescription>;
  titles: LoadedSet<GoldTitle>;
  language: LoadedSet<LanguageItem>;
}

export function loadGoldSets(dir: string): GoldSets {
  return {
    questions: loadSet(dir, GOLD_FILES.questions, GoldQuestion, "q"),
    descriptions: loadSet(dir, GOLD_FILES.descriptions, GoldDescription, "d"),
    titles: loadSet(dir, GOLD_FILES.titles, GoldTitle, "t"),
    language: loadSet(dir, GOLD_FILES.language, LanguageItem, "l"),
  };
}

export function allSets(g: GoldSets): Array<[GoldSetName, LoadedSet<{ reviewed: boolean }>]> {
  return [
    ["questions", g.questions],
    ["descriptions", g.descriptions],
    ["titles", g.titles],
    ["language", g.language],
  ];
}
