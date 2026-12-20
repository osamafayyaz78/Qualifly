import { describe, expect, it } from "vitest";
import {
  ApiErrorBody,
  AppError,
  CORE_IT_TRACKS,
  Condition,
  EmploymentType,
  HttpUrl,
  ItTrack,
  KnockoutType,
  newId,
  newShortId,
  Posting,
  QuestionFieldType,
  type QuestionVerdict,
  slugify,
  summarizePosting,
} from "./index";

const v = (result: QuestionVerdict["result"]): QuestionVerdict => ({
  questionId: newId(),
  knockoutType: "work_authorization",
  result,
  reason: "TEST",
  source: "form",
  sourceText: "Are you authorized to work in the US?",
});

describe("summarizePosting", () => {
  it.each([
    {
      name: "any likely knockout wins",
      input: ["pass", "likely_knockout", "unknown"],
      result: "likely_knockout",
    },
    { name: "all pass", input: ["pass", "pass"], result: "pass" },
    { name: "pass mixed with unknown", input: ["pass", "unknown"], result: "unknown" },
    { name: "only unknown", input: ["unknown"], result: "unknown" },
    { name: "zero verdicts is unknown, not pass", input: [], result: "unknown" },
  ] as const)("$name", ({ input, result }) => {
    const summary = summarizePosting(input.map(v));
    expect(summary.result).toBe(result);
    expect(summary.counts.pass + summary.counts.likelyKnockout + summary.counts.unknown).toBe(input.length);
  });

  it("returns counts", () => {
    expect(
      summarizePosting(["pass", "likely_knockout", "unknown", "unknown"].map((r) => v(r as never))).counts,
    ).toEqual({
      pass: 1,
      likelyKnockout: 1,
      unknown: 2,
    });
  });
});

const base = { source: "description", sourceText: "Must be based in the EU", confidence: 0.9 } as const;

const validExamples: Record<KnockoutType, unknown> = {
  work_authorization: { ...base, type: "work_authorization", countries: ["US"], mode: "any" },
  sponsorship: { ...base, type: "sponsorship", sponsorshipAvailable: null },
  location: {
    ...base,
    type: "location",
    allowedCountries: [],
    allowedRegions: ["EU"],
    allowedSubdivisions: [],
    excludedCountries: [],
  },
  timezone: {
    ...base,
    type: "timezone",
    timezones: ["America/New_York"],
    utcWindow: { startMinute: 780, endMinute: 1260 },
    minOverlapHours: 4,
  },
  onsite: { ...base, type: "onsite", mode: "hybrid", locations: ["London"] },
  min_experience: { ...base, type: "min_experience", years: 5, skill: null },
  degree: {
    ...base,
    type: "degree",
    minLevel: "bachelor",
    field: "Computer Science",
    equivalentAccepted: true,
  },
  certification: { ...base, type: "certification", names: ["AWS Solutions Architect"], mode: "any" },
  clearance: { ...base, type: "clearance", level: "TS/SCI", country: "US" },
  salary: { ...base, type: "salary", range: { min: 100000, max: 140000, currency: "USD", period: "year" } },
  start_date: { ...base, type: "start_date", maxNoticeDays: 30 },
  language: { ...base, type: "language", language: "de", minLevel: "C1" },
  other_required: {
    ...base,
    type: "other_required",
    questionText: "Do you own a car?",
    requiredAnswer: "yes",
  },
};

describe("Condition", () => {
  it("has an example for every knockout type", () => {
    expect(Object.keys(validExamples).sort()).toEqual([...KnockoutType.options].sort());
  });

  it.each(Object.entries(validExamples))("parses a valid %s condition", (_type, example) => {
    expect(Condition.safeParse(example).success).toBe(true);
  });

  it("accepts ISO 3166-2 subdivisions on a location condition (Spec 02 §5.1)", () => {
    const loc = { ...(validExamples.location as object), allowedCountries: ["US", "CA", "GB"] };
    for (const code of ["US-CA", "CA-ON", "GB-SCT", "US-DC"]) {
      expect(Condition.safeParse({ ...loc, allowedSubdivisions: [code] }).success).toBe(true);
    }
  });

  it.each([
    ["lowercase country code", { ...base, type: "work_authorization", countries: ["us"], mode: "any" }],
    ["empty country list", { ...base, type: "work_authorization", countries: [], mode: "any" }],
    ["confidence above 1", { ...base, confidence: 1.5, type: "sponsorship", sponsorshipAvailable: true }],
    ["empty source text", { ...base, sourceText: "", type: "start_date", maxNoticeDays: 30 }],
    ["unknown type", { ...base, type: "favourite_colour" }],
    ["bad CEFR level", { ...base, type: "language", language: "de", minLevel: "D1" }],
    ["bad subdivision code", { ...(validExamples.location as object), allowedSubdivisions: ["California"] }],
    [
      "missing allowedSubdivisions",
      { ...base, type: "location", allowedCountries: ["US"], allowedRegions: [], excludedCountries: [] },
    ],
    [
      "minute out of range",
      { ...(validExamples.timezone as object), utcWindow: { startMinute: 0, endMinute: 1440 } },
    ],
  ])("rejects %s", (_name, example) => {
    expect(Condition.safeParse(example).success).toBe(false);
  });
});

describe("ItTrack", () => {
  it("splits 13 core tracks from 6 adjacent ones", () => {
    expect(CORE_IT_TRACKS.size).toBe(13);
    expect(ItTrack.options.length).toBe(19);
    expect(CORE_IT_TRACKS.has("backend")).toBe(true);
    expect(CORE_IT_TRACKS.has("devrel")).toBe(false);
  });
});

describe("ids", () => {
  it("newId returns time-ordered UUIDv7 values", () => {
    const a = newId();
    const b = newId();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a[14]).toBe("7");
    expect(a <= b).toBe(true);
  });

  it("newShortId returns 8 unambiguous characters", () => {
    for (let i = 0; i < 50; i++) expect(newShortId()).toMatch(/^[a-km-np-z2-9]{8}$/);
  });

  it("slugify makes readable URL parts", () => {
    expect(slugify("Senior Backend Engineer (Remote, EU) — Платформа")).toBe(
      "senior-backend-engineer-remote-eu",
    );
    expect(slugify("Café Déjà Vu")).toBe("cafe-deja-vu");
  });
});

describe("errors", () => {
  it("AppError carries a code and HTTP status", () => {
    const err = new AppError("POSTING_NOT_FOUND", "No such posting", 404);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe("POSTING_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
  });

  it("ApiErrorBody validates the error response shape", () => {
    expect(
      ApiErrorBody.safeParse({ error: { code: "INTERNAL", message: "x", requestId: "r1" } }).success,
    ).toBe(true);
    expect(ApiErrorBody.safeParse({ error: { code: "NOPE", message: "x", requestId: "r1" } }).success).toBe(
      false,
    );
  });
});

describe("HttpUrl (posting links)", () => {
  it("accepts http and https", () => {
    expect(HttpUrl.safeParse("https://boards.greenhouse.io/acme/jobs/1").success).toBe(true);
    expect(HttpUrl.safeParse("http://example.com/apply?x=1").success).toBe(true);
  });

  it("rejects script and data URLs that would become stored XSS", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<b>x</b>",
      "ftp://a.com/x",
    ]) {
      expect(HttpUrl.safeParse(bad).success).toBe(false);
    }
  });
});

describe("Spec 01 additions", () => {
  it("defines EmploymentType and QuestionFieldType", () => {
    expect(EmploymentType.options).toEqual(["full_time", "part_time", "contract", "internship", "temporary"]);
    expect(QuestionFieldType.options).toEqual([
      "text",
      "textarea",
      "single_select",
      "multi_select",
      "boolean",
      "file",
      "other",
    ]);
  });

  it("Posting carries department and employment type (both nullable)", () => {
    const base = {
      id: newId(),
      companyId: newId(),
      companyName: "Pulumi",
      ats: "greenhouse",
      boardSlug: "pulumicorporation",
      externalJobId: "7984527003",
      title: "Senior Software Engineer",
      itTrack: "software_general",
      location: "Remote",
      remote: true,
      applyUrl: "https://example.com/a",
      jobUrl: "https://example.com/j",
      shortId: "abcdefgh",
      urlSlug: "pulumi/senior-software-engineer-abcdefgh",
      firstSeenAt: new Date(),
      lastChangedAt: new Date(),
      closedAt: null,
    };
    expect(
      Posting.parse({ ...base, department: "Engineering", employmentType: "full_time" }).department,
    ).toBe("Engineering");
    expect(Posting.parse({ ...base, department: null, employmentType: null }).employmentType).toBeNull();
    expect(Posting.safeParse({ ...base, department: null, employmentType: "permanent" }).success).toBe(false);
    expect(Posting.safeParse(base).success).toBe(false);
  });
});
