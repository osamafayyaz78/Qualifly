import { z } from "zod";
import { CefrLevel, ConditionSource, CountryCode, LanguageCode, Region } from "./enums";

const ConditionBase = z.object({
  /** Application form question or job description. */
  source: ConditionSource,
  /** Exact words, shown to the user next to every verdict. */
  sourceText: z.string().min(1),
  confidence: z.number().min(0).max(1),
});

const Minute = z.number().int().min(0).max(1439);

export const WorkAuthorizationCondition = ConditionBase.extend({
  type: z.literal("work_authorization"),
  countries: z.array(CountryCode).min(1),
  mode: z.enum(["any", "all"]),
});

export const SponsorshipCondition = ConditionBase.extend({
  type: z.literal("sponsorship"),
  /** null = not stated. */
  sponsorshipAvailable: z.boolean().nullable(),
});

export const LocationCondition = ConditionBase.extend({
  type: z.literal("location"),
  allowedCountries: z.array(CountryCode),
  allowedRegions: z.array(Region),
  /** ISO 3166-2, e.g. "US-CA", "CA-ON", "GB-SCT". Empty = whole countries (Spec 02 §5.1). */
  allowedSubdivisions: z.array(z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/, "Expected an ISO 3166-2 code")),
  excludedCountries: z.array(CountryCode),
});

export const TimezoneCondition = ConditionBase.extend({
  type: z.literal("timezone"),
  /** IANA names, e.g. "America/New_York". */
  timezones: z.array(z.string()),
  utcWindow: z.object({ startMinute: Minute, endMinute: Minute }).nullable(),
  minOverlapHours: z.number().min(0).max(24).nullable(),
});

export const OnsiteCondition = ConditionBase.extend({
  type: z.literal("onsite"),
  mode: z.enum(["onsite", "hybrid", "relocate"]),
  locations: z.array(z.string()),
});

export const MinExperienceCondition = ConditionBase.extend({
  type: z.literal("min_experience"),
  years: z.number().min(0).max(40),
  /** null = overall experience. */
  skill: z.string().nullable(),
});

export const DegreeCondition = ConditionBase.extend({
  type: z.literal("degree"),
  minLevel: z.enum(["bachelor", "master", "phd"]),
  field: z.string().nullable(),
  equivalentAccepted: z.boolean(),
});

export const CertificationCondition = ConditionBase.extend({
  type: z.literal("certification"),
  names: z.array(z.string()).min(1),
  mode: z.enum(["any", "all"]),
});

export const ClearanceCondition = ConditionBase.extend({
  type: z.literal("clearance"),
  level: z.string(),
  country: CountryCode,
});

/** Informational only: always produces an Unknown verdict, never a knockout. */
export const SalaryCondition = ConditionBase.extend({
  type: z.literal("salary"),
  range: z
    .object({
      min: z.number().nullable(),
      max: z.number().nullable(),
      /** ISO 4217; null when the text does not say which currency (a bare "$" may be US, Canadian, …; D47). */
      currency: z.string().length(3).nullable(),
      period: z.enum(["year", "month", "hour"]),
    })
    .nullable(),
});

export const StartDateCondition = ConditionBase.extend({
  type: z.literal("start_date"),
  maxNoticeDays: z.number().int().min(0),
});

export const LanguageCondition = ConditionBase.extend({
  type: z.literal("language"),
  language: LanguageCode,
  minLevel: CefrLevel.nullable(),
});

export const OtherRequiredCondition = ConditionBase.extend({
  type: z.literal("other_required"),
  questionText: z.string(),
  requiredAnswer: z.enum(["yes", "no"]),
});

export const Condition = z.discriminatedUnion("type", [
  WorkAuthorizationCondition,
  SponsorshipCondition,
  LocationCondition,
  TimezoneCondition,
  OnsiteCondition,
  MinExperienceCondition,
  DegreeCondition,
  CertificationCondition,
  ClearanceCondition,
  SalaryCondition,
  StartDateCondition,
  LanguageCondition,
  OtherRequiredCondition,
]);
export type Condition = z.infer<typeof Condition>;
