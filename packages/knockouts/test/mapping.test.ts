/** Place tables (§7.6), raw → core mapping and every consistency rule. */
import { Condition } from "@qualifly/core";
import { describe, expect, it } from "vitest";
import { mapConditions, mapQuestionResult } from "../src/map-conditions";
import {
  countryCode,
  currencyCode,
  languageCode,
  regionCode,
  subdivisionCode,
  timezoneNames,
} from "../src/places";
import type { RawCondition } from "../src/raw-schema";

// Pulumi's "Where do you currently reside?" options (Greenhouse job 7984527003), without the last "not in US" one.
const PULUMI_STATES =
  "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming".split(
    "|",
  );

describe("place tables", () => {
  it.each([
    ["USA", "US"],
    ["U.S.", "US"],
    ["United States of America", "US"],
    ["America", "US"],
    ["the United States", "US"],
    ["UK", "GB"],
    ["Great Britain", "GB"],
    ["England", "GB"],
    ["Deutschland", "DE"],
    ["Germany", "DE"],
    ["España", "ES"],
    ["México", "MX"],
    ["Brasil", "BR"],
    ["Türkiye", "TR"],
    ["Turkey", "TR"],
    ["Czech Republic", "CZ"],
    ["South Korea", "KR"],
    ["Côte d’Ivoire", "CI"],
    ["Saint Kitts and Nevis", "KN"],
    ["Bosnia & Herzegovina", "BA"],
    ["PK", "PK"],
    ["DEU", "DE"],
    ["Pakistan", "PK"],
    ["India", "IN"],
    ["Canada", "CA"],
  ])("country %j → %s", (text, code) => {
    expect(countryCode(text)).toBe(code);
  });

  it("does not guess unknown or ambiguous countries", () => {
    for (const t of ["Europe", "Remote", "Narnia", "Asia", "XX"]) expect(countryCode(t)).toBeNull();
  });

  it.each([
    ["EU", "EU"],
    ["European Union", "EU"],
    ["EEA", "EEA"],
    ["North America", "NA"],
    ["Americas", "NA"],
    ["LATAM", "LATAM"],
    ["Latin America", "LATAM"],
    ["APAC", "APAC"],
    ["EMEA", "EMEA"],
    ["MENA", "MENA"],
    ["anywhere", "WORLDWIDE"],
    ["globally", "WORLDWIDE"],
    ["Worldwide", "WORLDWIDE"],
    ["UK", "UK"],
  ])("region %j → %s", (text, code) => {
    expect(regionCode(text)).toBe(code);
  });

  it("maps every US state in Pulumi's residence question", () => {
    for (const s of PULUMI_STATES) expect(subdivisionCode(s), s).toMatch(/^US-[A-Z]{2}$/);
    expect(subdivisionCode("Washington")).toBe("US-WA");
    expect(subdivisionCode("Washington, D.C.")).toBe("US-DC");
  });

  it.each([
    ["California", "US-CA"],
    ["CA", "US-CA"],
    ["NY", "US-NY"],
    ["Texas, USA", "US-TX"],
    ["Ontario", "CA-ON"],
    ["Québec", "CA-QC"],
    ["ON, Canada", "CA-ON"],
    ["BC", "CA-BC"],
    ["Scotland", "GB-SCT"],
    ["Northern Ireland", "GB-NIR"],
    ["Puerto Rico", "US-PR"],
  ])("subdivision %j → %s", (text, code) => {
    expect(subdivisionCode(text)).toBe(code);
  });

  it("keeps metro areas and contradictions out of subdivisions", () => {
    for (const t of ["Greater London", "Bay Area", "NYC", "Texas, Canada", "ca"])
      expect(subdivisionCode(t)).toBeNull();
  });

  it("maps languages to ISO 639-1, names and native names", () => {
    expect(languageCode("German")).toBe("de");
    expect(languageCode("Deutsch")).toBe("de");
    expect(languageCode("español")).toBe("es");
    expect(languageCode("Mandarin")).toBe("zh");
    expect(languageCode("Brazilian Portuguese")).toBe("pt");
    expect(languageCode("fr")).toBe("fr");
    expect(languageCode("Cantonese")).toBeNull();
    expect(languageCode("Klingon")).toBeNull();
  });

  it("maps currencies to ISO 4217 and refuses a bare dollar sign", () => {
    expect(currencyCode("USD")).toBe("USD");
    expect(currencyCode("usd")).toBe("USD");
    expect(currencyCode("US$")).toBe("USD");
    expect(currencyCode("€")).toBe("EUR");
    expect(currencyCode("euros")).toBe("EUR");
    expect(currencyCode("£")).toBe("GBP");
    expect(currencyCode("C$")).toBe("CAD");
    expect(currencyCode("Canadian dollars")).toBe("CAD");
    expect(currencyCode("Euro")).toBe("EUR");
    expect(currencyCode("$")).toBeNull();
    expect(currencyCode("dollars")).toBeNull();
    expect(currencyCode("XYZ")).toBeNull();
  });

  it("maps time zones to IANA names", () => {
    expect(timezoneNames("EST")).toEqual(["America/New_York"]);
    expect(timezoneNames("Pacific Time")).toEqual(["America/Los_Angeles"]);
    expect(timezoneNames("CET")).toEqual(["Europe/Paris"]);
    expect(timezoneNames("UTC")).toEqual(["Etc/UTC"]);
    expect(timezoneNames("UTC+2")).toEqual(["Etc/GMT-2"]);
    expect(timezoneNames("GMT-5")).toEqual(["Etc/GMT+5"]);
    expect(timezoneNames("Europe/Berlin")).toEqual(["Europe/Berlin"]);
    expect(timezoneNames("US time zones")).toHaveLength(4);
    expect(timezoneNames("IST")).toBeNull();
    expect(timezoneNames("UTC+5:30")).toBeNull();
    expect(timezoneNames("Mars/Olympus")).toBeNull();
  });
});

const ctx = { source: "form" as const, sourceText: "Question?", confidence: 0.9, threshold: 0.7 };
const one = (raw: RawCondition, c = ctx) => mapConditions([raw], c);
const ok = (raw: RawCondition) => {
  const r = one(raw);
  if (!r.ok) throw new Error(r.error);
  return r.conditions[0] as Condition;
};

describe("mapConditions", () => {
  it("maps every type to a valid core condition with code-set source, sourceText and confidence", () => {
    const raws: RawCondition[] = [
      { type: "work_authorization", countries: ["United States"], mode: "any" },
      { type: "sponsorship", sponsorshipAvailable: null },
      {
        type: "location",
        allowed: { countries: ["Canada"], regions: ["EU"], subdivisions: ["California"] },
        excludedCountries: ["Russia"],
      },
      {
        type: "timezone",
        timezones: ["ET"],
        utcWindow: { startMinute: 780, endMinute: 1260 },
        minOverlapHours: 4,
      },
      { type: "onsite", mode: "hybrid", locations: ["NYC"] },
      { type: "min_experience", years: 5, skill: null },
      { type: "degree", minLevel: "bachelor", field: "CS", equivalentAccepted: true },
      { type: "certification", names: ["CISSP"], mode: "any" },
      { type: "clearance", level: "TS/SCI", country: "U.S." },
      { type: "salary", range: { min: 100, max: 200, currency: "USD", period: "year" } },
      { type: "start_date", maxNoticeDays: 30 },
      { type: "language", language: "German", minLevel: "C1" },
      { type: "other_required", requiredAnswer: "yes" },
    ];
    const r = mapConditions(raws, { ...ctx, sourceText: "  Do   you\nqualify? " });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.conditions).toHaveLength(13);
    for (const c of r.conditions) {
      expect(Condition.safeParse(c).success).toBe(true);
      expect(c).toMatchObject({ source: "form", sourceText: "Do you qualify?", confidence: 0.9 });
    }
    expect(r.conditions[2]).toMatchObject({
      allowedCountries: ["CA", "US"],
      allowedRegions: ["EU"],
      allowedSubdivisions: ["US-CA"],
      excludedCountries: ["RU"],
    });
    expect(r.conditions[3]).toMatchObject({ timezones: ["America/New_York"] });
    expect(r.conditions[8]).toMatchObject({ country: "US" });
    expect(r.conditions[11]).toMatchObject({ language: "de", minLevel: "C1" });
    expect(r.conditions[12]).toMatchObject({ questionText: "Do you qualify?", requiredAnswer: "yes" });
  });

  it("expands EU work authorization to member states and maps UK to GB", () => {
    const c = ok({ type: "work_authorization", countries: ["EU", "UK"], mode: "any" });
    expect(c).toMatchObject({ type: "work_authorization", mode: "any" });
    if (c.type !== "work_authorization") return;
    expect(c.countries).toContain("DE");
    expect(c.countries).toContain("GB");
    expect(c.countries).toHaveLength(28);
  });

  it("accepts a region written as a country and a country written as a region", () => {
    const c = ok({
      type: "location",
      allowed: { countries: ["EU"], regions: ["United States"], subdivisions: [] },
      excludedCountries: [],
    });
    expect(c).toMatchObject({ allowedCountries: ["US"], allowedRegions: ["EU"] });
  });

  it.each<[string, RawCondition]>([
    ["unknown country", { type: "work_authorization", countries: ["Narnia"], mode: "any" }],
    [
      "unknown region",
      {
        type: "location",
        allowed: { countries: [], regions: ["Europe"], subdivisions: [] },
        excludedCountries: [],
      },
    ],
    [
      "unknown excluded country",
      {
        type: "location",
        allowed: { countries: ["US"], regions: [], subdivisions: [] },
        excludedCountries: ["Mordor"],
      },
    ],
    ["unknown language", { type: "language", language: "Klingon", minLevel: null }],
    ["bare dollar currency", { type: "salary", range: { min: 1, max: 2, currency: "$", period: "year" } }],
    ["unknown time zone", { type: "timezone", timezones: ["IST"], utcWindow: null, minOverlapHours: null }],
    ["unknown clearance country", { type: "clearance", level: "Secret", country: "the government" }],
    ["years above 40", { type: "min_experience", years: 41, skill: null }],
    ["negative years", { type: "min_experience", years: -1, skill: null }],
    ["notice above 365 days", { type: "start_date", maxNoticeDays: 366 }],
    [
      "minute above 1439",
      {
        type: "timezone",
        timezones: [],
        utcWindow: { startMinute: 0, endMinute: 1440 },
        minOverlapHours: null,
      },
    ],
    [
      "salary min above max",
      { type: "salary", range: { min: 200, max: 100, currency: "USD", period: "year" } },
    ],
    [
      "location with no place",
      { type: "location", allowed: { countries: [], regions: [], subdivisions: [] }, excludedCountries: [] },
    ],
    ["timezone stating nothing", { type: "timezone", timezones: [], utcWindow: null, minOverlapHours: null }],
  ])("fails the whole item on %s (never guesses)", (_name, raw) => {
    const r = mapConditions([{ type: "sponsorship", sponsorshipAvailable: null }, raw], ctx);
    expect(r.ok).toBe(false);
  });

  it("keeps salary min = max and open-ended ranges", () => {
    expect(
      ok({ type: "salary", range: { min: 100, max: 100, currency: "EUR", period: "hour" } }),
    ).toMatchObject({
      range: { currency: "EUR" },
    });
    expect(
      ok({ type: "salary", range: { min: null, max: 90, currency: "GBP", period: "year" } }),
    ).toBeTruthy();
    expect(ok({ type: "salary", range: null })).toMatchObject({ range: null });
  });

  it("keeps unknown subdivisions out of the condition and caps confidence below the threshold", () => {
    const r = one({
      type: "location",
      allowed: { countries: ["United Kingdom"], regions: [], subdivisions: ["Greater London"] },
      excludedCountries: [],
    });
    expect(r).toMatchObject({ ok: true, confidence: 0.69, unknownSubdivisions: ["Greater London"] });
    if (!r.ok) return;
    expect(r.conditions[0]).toMatchObject({
      allowedCountries: ["GB"],
      allowedSubdivisions: [],
      confidence: 0.69,
    });
  });

  it("fails when only unknown subdivisions are left", () => {
    expect(
      one({
        type: "location",
        allowed: { countries: [], regions: [], subdivisions: ["Bay Area"] },
        excludedCountries: [],
      }).ok,
    ).toBe(false);
  });

  it("adds a subdivision's country", () => {
    expect(
      ok({
        type: "location",
        allowed: { countries: [], regions: [], subdivisions: ["NY", "Ontario"] },
        excludedCountries: [],
      }),
    ).toMatchObject({ allowedCountries: ["US", "CA"], allowedSubdivisions: ["US-NY", "CA-ON"] });
  });

  it("treats isScreening false with conditions as a contradiction", () => {
    expect(
      mapQuestionResult(
        {
          isScreening: false,
          conditions: [{ type: "sponsorship", sponsorshipAvailable: null }],
          confidence: 0.9,
          note: null,
        },
        { sourceText: "Q", threshold: 0.7 },
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("isScreening") });
    expect(
      mapQuestionResult(
        { isScreening: true, conditions: [], confidence: 0.8, note: null },
        { sourceText: "Q", threshold: 0.7 },
      ),
    ).toMatchObject({ ok: true, conditions: [], confidence: 0.8 });
  });
});
