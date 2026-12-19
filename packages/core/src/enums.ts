import { z } from "zod";

/** Applicant tracking systems Qualifly reads from (Spec 00 §5.1). */
export const ATS = z.enum(["greenhouse", "lever", "ashby", "workable"]);
export type ATS = z.infer<typeof ATS>;

/** Bump when knockout types are added or split; cached classifications are then re-run. */
export const KNOCKOUT_TAXONOMY_VERSION = "v1" as const;

export const KnockoutType = z.enum([
  "work_authorization",
  "sponsorship",
  "location",
  "timezone",
  "onsite",
  "min_experience",
  "degree",
  "certification",
  "clearance",
  "salary",
  "start_date",
  "language",
  "other_required",
]);
export type KnockoutType = z.infer<typeof KnockoutType>;

const CORE_TRACKS = [
  "eng_leadership",
  "security",
  "devops_sre",
  "qa_test",
  "ml_ai",
  "data_engineering",
  "mobile",
  "frontend",
  "fullstack",
  "backend",
  "product_design",
  "product_management",
  "software_general",
] as const;

const ADJACENT_TRACKS = [
  "solutions_engineering",
  "technical_support",
  "it_ops",
  "tpm_delivery",
  "analytics",
  "devrel",
] as const;

export const ItTrack = z.enum([...CORE_TRACKS, ...ADJACENT_TRACKS]);
export type ItTrack = z.infer<typeof ItTrack>;

/** Tracks shown by default; the rest are "adjacent" and hidden behind a toggle. */
export const CORE_IT_TRACKS: ReadonlySet<ItTrack> = new Set<ItTrack>(CORE_TRACKS);

/** Employment type of a posting, normalized from each ATS's wording (Spec 01 §5.1). */
export const EmploymentType = z.enum(["full_time", "part_time", "contract", "internship", "temporary"]);
export type EmploymentType = z.infer<typeof EmploymentType>;

/** Answer field of an application form question (Spec 01 §5.1). */
export const QuestionFieldType = z.enum([
  "text",
  "textarea",
  "single_select",
  "multi_select",
  "boolean",
  "file",
  "other",
]);
export type QuestionFieldType = z.infer<typeof QuestionFieldType>;

export const VerdictResult = z.enum(["pass", "likely_knockout", "unknown"]);
export type VerdictResult = z.infer<typeof VerdictResult>;

export const ConditionSource = z.enum(["form", "description"]);
export type ConditionSource = z.infer<typeof ConditionSource>;

export const Region = z.enum(["EU", "EEA", "UK", "NA", "LATAM", "APAC", "EMEA", "MENA", "WORLDWIDE"]);
export type Region = z.infer<typeof Region>;

/** ISO 3166-1 alpha-2, e.g. "US", "PK". */
export const CountryCode = z.string().regex(/^[A-Z]{2}$/, "Expected an ISO 3166-1 alpha-2 country code");
/** ISO 639-1, e.g. "en", "de". */
export const LanguageCode = z.string().regex(/^[a-z]{2}$/, "Expected an ISO 639-1 language code");
export const CefrLevel = z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]);
export type CefrLevel = z.infer<typeof CefrLevel>;
