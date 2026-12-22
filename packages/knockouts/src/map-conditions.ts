/**
 * Raw LLM conditions → core `Condition`s, with the consistency checks of Spec 02 §7.6 (Q6b, Q6c).
 * Code decides: every place, language, currency and time zone goes through the static tables in places.ts, and
 * anything that does not map fails the whole item. The only exception is an unknown subdivision ("Greater London",
 * "Bay Area"): it is kept out of the condition and the item's confidence is capped just below the threshold, so it
 * goes to the larger model and then to review if still unsure.
 */
import { Condition, type ConditionSource, type Region } from "@qualifly/core";
import {
  countryCode,
  currencyCode,
  EEA_COUNTRIES,
  EU_COUNTRIES,
  isAmbiguousPlace,
  languageCode,
  regionCode,
  subdivisionCode,
  subdivisionCountry,
  timezoneNames,
} from "./places";
import type { RawCondition, RawQuestionResult } from "./raw-schema";

export interface MapContext {
  source: ConditionSource;
  /** The form question's label or the description quote; set by code, never by the model. */
  sourceText: string;
  /** The model's confidence for the item. */
  confidence: number;
  /** llm.confidence_threshold. */
  threshold: number;
}

export type MapResult =
  | {
      ok: true;
      conditions: Condition[];
      /** The model's confidence after caps (§7.6); every stored condition carries it. */
      confidence: number;
      /** Subdivisions kept out of the condition because no table knows them. */
      unknownSubdivisions: string[];
    }
  | { ok: false; error: string };

class MappingFailure extends Error {}

const fail = (msg: string): never => {
  throw new MappingFailure(msg);
};

function uniq<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

function requireCountry(text: string, what: string): string {
  return countryCode(text) ?? fail(`unknown ${what} "${text}"`);
}

/** Shared by location and work authorization: a country, or a region word written where a country was expected. */
function placeAsCountryOrRegion(
  text: string,
): { country?: string; region?: Region; subdivision?: string } | null {
  if (isAmbiguousPlace(text)) fail(`ambiguous place "${text}" (country or state?)`);
  const c = countryCode(text);
  if (c) return { country: c };
  const r = regionCode(text);
  if (r) return { region: r };
  const s = subdivisionCode(text);
  if (s) return { subdivision: s };
  return null;
}

function mapOne(
  raw: RawCondition,
  base: { source: ConditionSource; sourceText: string; confidence: number },
  unknownSubdivisions: string[],
): Condition {
  switch (raw.type) {
    case "work_authorization": {
      const countries: string[] = [];
      let blocs = 0;
      let others = 0;
      for (const text of raw.countries) {
        const c = countryCode(text);
        if (c) {
          countries.push(c);
          others++;
          continue;
        }
        if (isAmbiguousPlace(text)) fail(`ambiguous country "${text}"`);
        const r = regionCode(text);
        if (r === "EU" || r === "EEA") {
          countries.push(...(r === "EU" ? EU_COUNTRIES : EEA_COUNTRIES));
          blocs++;
        } else if (r === "UK") {
          countries.push("GB");
          others++;
        } else fail(`unknown work-authorization country "${text}"`);
      }
      // A bloc means "any member state". "all" with a bloc plus anything else can't be expressed: never guessed.
      if (blocs > 0 && raw.mode === "all" && (others > 0 || blocs > 1))
        fail('work authorization "all" over a region and other places');
      return {
        ...base,
        type: "work_authorization",
        countries: uniq(countries),
        mode: blocs > 0 ? "any" : raw.mode,
      };
    }
    case "sponsorship":
      return { ...base, type: "sponsorship", sponsorshipAvailable: raw.sponsorshipAvailable };
    case "location": {
      const countries: string[] = [];
      const regions: Region[] = [];
      const subdivisions: string[] = [];
      const add = (p: { country?: string; region?: Region; subdivision?: string }) => {
        if (p.country) countries.push(p.country);
        if (p.region) regions.push(p.region);
        if (p.subdivision) subdivisions.push(p.subdivision);
      };
      for (const text of raw.allowed.countries)
        add(placeAsCountryOrRegion(text) ?? fail(`unknown country "${text}"`));
      for (const text of raw.allowed.regions) {
        const r = regionCode(text);
        if (r) regions.push(r);
        else add(placeAsCountryOrRegion(text) ?? fail(`unknown region "${text}"`));
      }
      const ambiguousNames: string[] = [];
      for (const text of raw.allowed.subdivisions) {
        const s = subdivisionCode(text);
        if (s) subdivisions.push(s);
        else unknownSubdivisions.push(text);
        if (s && !/^[A-Z]{2}$/.test(text.trim()) && isAmbiguousPlace(text)) ambiguousNames.push(text);
      }
      // "Georgia" is the US state only next to other US states; alone it could be the country.
      if (
        ambiguousNames.length > 0 &&
        subdivisions.filter((x) => x.startsWith("US-")).length <= ambiguousNames.length
      )
        fail(`ambiguous subdivision "${ambiguousNames[0]}" (state or country?)`);
      // A subdivision implies its country.
      for (const s of subdivisions) countries.push(subdivisionCountry(s));
      const excluded = raw.excludedCountries.map((t) => requireCountry(t, "excluded country"));
      // "Are you located in Cuba, Iran, …?" states only exclusions: anywhere else is allowed (policy P6).
      if (countries.length + regions.length + subdivisions.length === 0 && excluded.length > 0)
        regions.push("WORLDWIDE");
      if (countries.length + regions.length + subdivisions.length === 0)
        fail("location condition lists no known country, region or subdivision");
      return {
        ...base,
        type: "location",
        allowedCountries: uniq(countries),
        allowedRegions: uniq(regions),
        allowedSubdivisions: uniq(subdivisions),
        excludedCountries: uniq(excluded),
      };
    }
    case "timezone": {
      const zones: string[] = [];
      for (const text of raw.timezones)
        zones.push(...(timezoneNames(text) ?? fail(`unknown time zone "${text}"`)));
      const w = raw.utcWindow;
      if (w && [w.startMinute, w.endMinute].some((m) => m < 0 || m > 1439))
        fail("utcWindow minutes must be 0–1439");
      if (raw.minOverlapHours !== null && (raw.minOverlapHours < 0 || raw.minOverlapHours > 24))
        fail("minOverlapHours must be 0–24");
      if (zones.length === 0 && !w && raw.minOverlapHours === null) fail("timezone condition states nothing");
      return {
        ...base,
        type: "timezone",
        timezones: uniq(zones),
        utcWindow: w,
        minOverlapHours: raw.minOverlapHours,
      };
    }
    case "onsite":
      return { ...base, type: "onsite", mode: raw.mode, locations: raw.locations };
    case "min_experience":
      if (raw.years < 0 || raw.years > 40) fail("min_experience.years must be 0–40");
      return { ...base, type: "min_experience", years: raw.years, skill: raw.skill };
    case "degree":
      return {
        ...base,
        type: "degree",
        minLevel: raw.minLevel,
        field: raw.field,
        equivalentAccepted: raw.equivalentAccepted,
      };
    case "certification":
      return { ...base, type: "certification", names: raw.names, mode: raw.mode };
    case "clearance":
      return {
        ...base,
        type: "clearance",
        level: raw.level,
        country: requireCountry(raw.country, "clearance country"),
      };
    case "salary": {
      if (!raw.range) return { ...base, type: "salary", range: null };
      const { min, max, period } = raw.range;
      // Salary is informational, so an unclear currency ("$") is stored as unknown, never guessed and never a reason
      // to lose the amounts or the item's other conditions (D47).
      const currency = currencyCode(raw.range.currency);
      if (min !== null && max !== null && min > max) fail("salary min is above max");
      return { ...base, type: "salary", range: { min, max, currency, period } };
    }
    case "start_date":
      if (raw.maxNoticeDays < 0 || raw.maxNoticeDays > 365) fail("start_date.maxNoticeDays must be 0–365");
      return { ...base, type: "start_date", maxNoticeDays: raw.maxNoticeDays };
    case "language":
      return {
        ...base,
        type: "language",
        language: languageCode(raw.language) ?? fail(`unknown language "${raw.language}"`),
        minLevel: raw.minLevel,
      };
    case "other_required":
      return {
        ...base,
        type: "other_required",
        questionText: base.sourceText,
        requiredAnswer: raw.requiredAnswer,
      };
  }
}

/** Maps every raw condition of one item; any failure fails the whole item (never a partial guess). */
export function mapConditions(raw: RawCondition[], ctx: MapContext): MapResult {
  const unknownSubdivisions: string[] = [];
  let confidence = Math.min(1, Math.max(0, ctx.confidence));
  try {
    const sourceText = ctx.sourceText.replace(/\s+/g, " ").trim();
    if (!sourceText) fail("empty source text");
    const conditions = raw.map((r) =>
      mapOne(r, { source: ctx.source, sourceText, confidence: 0 }, unknownSubdivisions),
    );
    if (unknownSubdivisions.length > 0) confidence = Math.min(confidence, Math.max(0, ctx.threshold - 0.01));
    const final: Condition[] = [];
    for (const c of conditions) {
      const parsed = Condition.safeParse({ ...c, confidence });
      if (!parsed.success) fail(`${c.type}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
      else final.push(parsed.data);
    }
    return { ok: true, conditions: final, confidence, unknownSubdivisions };
  } catch (err) {
    if (err instanceof MappingFailure) return { ok: false, error: err.message };
    throw err;
  }
}

/** A form-question result: `isScreening = false` with conditions is a contradiction (§7.4). */
export function mapQuestionResult(
  r: RawQuestionResult,
  ctx: Omit<MapContext, "confidence" | "source">,
): MapResult {
  if (!r.isScreening && r.conditions.length > 0)
    return { ok: false, error: "isScreening is false but conditions are present" };
  return mapConditions(r.conditions, { ...ctx, source: "form", confidence: r.confidence });
}
