/**
 * What the LLM returns (Spec 02 §5.3). The LLM never produces ISO codes or final conditions: places, languages,
 * currencies and time zones are copied as written and mapped by code (map-conditions.ts).
 */
import { z } from "zod";

export const RawPlaces = z.object({
  /** As written: "United States", "UK", "Deutschland". */
  countries: z.array(z.string()),
  /** As written: "EU", "EMEA", "LATAM", "worldwide". */
  regions: z.array(z.string()),
  /** As written: "California", "Ontario", "Greater London". */
  subdivisions: z.array(z.string()),
});
export type RawPlaces = z.infer<typeof RawPlaces>;

export const RawCondition = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("work_authorization"),
    countries: z.array(z.string()).min(1),
    mode: z.enum(["any", "all"]),
  }),
  z.object({ type: z.literal("sponsorship"), sponsorshipAvailable: z.boolean().nullable() }),
  z.object({ type: z.literal("location"), allowed: RawPlaces, excludedCountries: z.array(z.string()) }),
  z.object({
    type: z.literal("timezone"),
    timezones: z.array(z.string()),
    utcWindow: z.object({ startMinute: z.number().int(), endMinute: z.number().int() }).nullable(),
    minOverlapHours: z.number().nullable(),
  }),
  z.object({
    type: z.literal("onsite"),
    mode: z.enum(["onsite", "hybrid", "relocate"]),
    locations: z.array(z.string()),
  }),
  z.object({ type: z.literal("min_experience"), years: z.number(), skill: z.string().nullable() }),
  z.object({
    type: z.literal("degree"),
    minLevel: z.enum(["bachelor", "master", "phd"]),
    field: z.string().nullable(),
    equivalentAccepted: z.boolean(),
  }),
  z.object({
    type: z.literal("certification"),
    names: z.array(z.string()).min(1),
    mode: z.enum(["any", "all"]),
  }),
  z.object({ type: z.literal("clearance"), level: z.string(), country: z.string() }),
  z.object({
    type: z.literal("salary"),
    range: z
      .object({
        min: z.number().nullable(),
        max: z.number().nullable(),
        currency: z.string(),
        period: z.enum(["year", "month", "hour"]),
      })
      .nullable(),
  }),
  z.object({ type: z.literal("start_date"), maxNoticeDays: z.number().int() }),
  z.object({
    type: z.literal("language"),
    language: z.string(),
    minLevel: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]).nullable(),
  }),
  z.object({ type: z.literal("other_required"), requiredAnswer: z.enum(["yes", "no"]) }),
]);
export type RawCondition = z.infer<typeof RawCondition>;

/** Form question classification. */
export const RawQuestionResult = z.object({
  /** false: identity, links, marketing, free-form essays. */
  isScreening: z.boolean(),
  /** Empty when not screening or when nothing is stated. */
  conditions: z.array(RawCondition).max(4),
  confidence: z.number().min(0).max(1),
  /** Short reason, kept for review; never shown to users. */
  note: z.string().max(200).nullable(),
});
export type RawQuestionResult = z.infer<typeof RawQuestionResult>;

/** Description extraction. */
export const RawDescriptionResult = z.object({
  requirements: z
    .array(
      z
        .object({
          /** The number of the kept sentence (1-based), so the model need not copy it (D45). */
          sentence: z.number().int().min(1).optional(),
          /** Older form: an exact quote of the given text (§7.5), still accepted. */
          quote: z.string().min(1).max(500).optional(),
          strength: z.enum(["required", "preferred"]),
          conditions: z.array(RawCondition).min(1).max(4),
          confidence: z.number().min(0).max(1),
        })
        .refine((r) => r.sentence !== undefined || r.quote !== undefined, "sentence or quote is required"),
    )
    .max(20),
});
export type RawDescriptionResult = z.infer<typeof RawDescriptionResult>;
export type RawRequirement = RawDescriptionResult["requirements"][number];
