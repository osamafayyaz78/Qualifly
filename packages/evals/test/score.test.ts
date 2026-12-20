/** Scoring, gate and calibration on small synthetic sets with known answers (§8.2). */
import type { Condition } from "@qualifly/core";
import { describe, expect, it } from "vitest";
import { calibrate } from "../src/calibrate";
import { type GoldQuestion, GoldTitle, parseJsonl } from "../src/data";
import {
  compareKeyFields,
  type EvalScores,
  evaluateGate,
  languageAccuracy,
  prefilterRecall,
  type QuestionPrediction,
  scoreDescriptions,
  scoreQuestions,
  skipListConflicts,
  titleScores,
  typeSet,
} from "../src/score";

const meta = { source: "form", sourceText: "q", confidence: 0.9 } as const;
const gq = (conditions: GoldQuestion["conditions"], text = "Q?"): GoldQuestion & { id: string } => ({
  id: text,
  text,
  fieldType: "single_select",
  options: ["Yes", "No"],
  isScreening: conditions.length > 0,
  conditions,
  reviewed: true,
});
const pred = (
  gold: GoldQuestion & { id: string },
  conditions: Condition[] | null,
  confidence = 0.9,
): QuestionPrediction => ({
  id: gold.id,
  gold,
  conditions,
  confidence,
  status: conditions === null ? "pending" : "classified",
  method: "llm_small",
});
const sponsorG = { type: "sponsorship" as const, sponsorshipAvailable: null };
const sponsorP: Condition = { ...meta, ...sponsorG };
const locG = {
  type: "location" as const,
  allowedCountries: ["US"],
  allowedRegions: [],
  allowedSubdivisions: [],
  excludedCountries: [],
};

describe("scoreQuestions", () => {
  it("counts an item correct when its type set equals the gold set (both empty included)", () => {
    const a = gq([sponsorG], "a");
    const b = gq([], "b");
    const c = gq([locG], "c");
    const d = gq([sponsorG], "d");
    const s = scoreQuestions([
      pred(a, [sponsorP]),
      pred(b, []),
      pred(c, [sponsorP]), // wrong type
      pred(d, null), // failed: always wrong
    ]);
    expect(s).toMatchObject({ n: 4, correct: 2, accuracy: 0.5 });
    expect(s.perType.sponsorship).toMatchObject({ n: 2, correct: 1, accuracy: 0.5, gated: false });
    expect(s.perType.location).toMatchObject({ n: 1, correct: 0 });
    expect(s.statuses).toEqual({ classified: 3, needs_review: 0, pending: 1 });
    expect(s.mistakes.map((m) => m.id)).toEqual(["c", "d"]);
  });

  it("gates a type only with at least 15 gold items", () => {
    const preds = Array.from({ length: 15 }, (_, i) =>
      pred(gq([sponsorG], `s${i}`), i < 11 ? [sponsorP] : []),
    );
    const s = scoreQuestions(preds);
    expect(s.perType.sponsorship).toMatchObject({ n: 15, correct: 11, gated: true });
  });

  it("compares key fields only for items whose types match", () => {
    const g = gq([locG, { type: "work_authorization", countries: ["US", "CA"], mode: "any" }], "x");
    const s = scoreQuestions([
      pred(g, [
        { ...meta, ...locG, allowedCountries: ["US"], allowedSubdivisions: ["US-CA"] },
        { ...meta, type: "work_authorization", countries: ["CA", "US"], mode: "all" },
      ]),
      pred(gq([locG], "y"), [sponsorP]),
    ]);
    // location: countries ✓ regions ✓ subdivisions ✗; work authorization: countries ✓ (as sets) mode ✗
    expect(s.keyFields).toEqual({ compared: 5, matched: 3, accuracy: 0.6 });
    expect(s.mistakes[0]).toMatchObject({ id: "x", fields: ["allowedSubdivisions", "mode"] });
  });
});

describe("compareKeyFields", () => {
  it.each<[string, Parameters<typeof compareKeyFields>[0], Condition, number, number]>([
    ["sponsorship", sponsorG, { ...sponsorP, sponsorshipAvailable: false }, 1, 0],
    [
      "years",
      { type: "min_experience", years: 5, skill: null },
      { ...meta, type: "min_experience", years: 5, skill: "Go" },
      1,
      1,
    ],
    [
      "degree",
      { type: "degree", minLevel: "master", field: null, equivalentAccepted: false },
      { ...meta, type: "degree", minLevel: "bachelor", field: null, equivalentAccepted: false },
      1,
      0,
    ],
    [
      "language",
      { type: "language", language: "de", minLevel: "C1" },
      { ...meta, type: "language", language: "de", minLevel: null },
      2,
      1,
    ],
    [
      "clearance",
      { type: "clearance", level: "TS", country: "US" },
      { ...meta, type: "clearance", level: "Secret", country: "US" },
      1,
      1,
    ],
    [
      "onsite",
      { type: "onsite", mode: "hybrid", locations: [] },
      { ...meta, type: "onsite", mode: "hybrid", locations: ["NYC"] },
      1,
      1,
    ],
    [
      "other",
      { type: "other_required", requiredAnswer: "yes" },
      { ...meta, type: "other_required", questionText: "q", requiredAnswer: "no" },
      1,
      0,
    ],
    [
      "timezone (no key fields)",
      { type: "timezone", timezones: [], utcWindow: null, minOverlapHours: 4 },
      { ...meta, type: "timezone", timezones: [], utcWindow: null, minOverlapHours: 2 },
      0,
      0,
    ],
  ])("%s", (_n, gold, p, compared, matched) => {
    expect(compareKeyFields(gold, p)).toMatchObject({ compared, matched });
  });
});

describe("descriptions, pre-filter, language, titles, skip list", () => {
  const desc = {
    id: "d1",
    ats: "greenhouse" as const,
    descriptionText:
      "We build tools.\nYou must be authorized to work in the United States.\nWe like a person who smiles at people.",
    requirements: [
      {
        sentence: "You must be authorized to work in the United States.",
        conditions: [{ type: "work_authorization" as const, countries: ["US"], mode: "any" as const }],
      },
      {
        sentence: "We like a person who smiles at people.",
        conditions: [{ type: "other_required" as const, requiredAnswer: "yes" as const }],
      },
    ],
    reviewed: true,
  };

  it("scores description recall and precision by type per posting", () => {
    const s = scoreDescriptions([
      { id: "d1", gold: desc, predictedTypes: ["work_authorization", "salary"] },
      { id: "d2", gold: { ...desc, requirements: [] }, predictedTypes: [] },
      { id: "d3", gold: desc, predictedTypes: null },
    ]);
    expect(s).toMatchObject({
      postings: 3,
      goldTypes: 4,
      predictedTypes: 2,
      matchedTypes: 1,
      recall: 0.25,
      precision: 0.5,
      failed: 1,
    });
  });

  it("measures pre-filter recall on gold sentences and lists the misses", () => {
    const r = prefilterRecall([desc]);
    expect(r).toMatchObject({ sentences: 2, kept: 1, recall: 0.5 });
    expect(r.missed).toEqual([{ id: "d1", sentence: "We like a person who smiles at people." }]);
  });

  it("counts a gold sentence as kept only when a kept sentence contains all of it", () => {
    const g = {
      ...desc,
      id: "d2",
      // The pre-filter splits this line into two sentences; only the second matches a pattern.
      descriptionText: "We are growing fast. Remote within the US only.",
      requirements: [
        {
          sentence: "We are growing fast. Remote within the US only.",
          conditions: [{ type: "other_required" as const, requiredAnswer: "yes" as const }],
        },
        {
          sentence: "Remote within the US only.",
          conditions: [{ type: "other_required" as const, requiredAnswer: "yes" as const }],
        },
      ],
    };
    expect(prefilterRecall([g])).toMatchObject({ sentences: 2, kept: 1 });
  });

  it("scores language detection", () => {
    const en = "We are a small team and we are hiring engineers to work with us in the cloud. ".repeat(6);
    const de = "Wir suchen eine erfahrene Entwicklerin für unser Team in Berlin und bieten viel. ".repeat(6);
    expect(
      languageAccuracy([
        { id: "a", text: en, language: "en", reviewed: true },
        { id: "b", text: de, language: "other", reviewed: true },
        { id: "c", text: de, language: "en", reviewed: true },
      ]),
    ).toMatchObject({ n: 3, correct: 2, wrong: [{ id: "c", expected: "en" }] });
  });

  it("scores IT title precision, recall and track accuracy against itTrack", () => {
    const { rows } = parseJsonl(
      [
        '{"title":"Senior Backend Engineer","isIt":true,"track":"backend"}',
        '{"title":"Account Executive","isIt":false,"track":null}',
        '{"title":"Frontend Engineer","isIt":true,"track":"backend"}',
        '{"title":"Chief of Staff","isIt":true,"track":"eng_leadership"}',
      ].join("\n"),
      GoldTitle,
      "t",
    );
    expect(titleScores(rows)).toMatchObject({
      n: 4,
      precision: 1,
      recall: 2 / 3,
      trackAccuracy: 0.5,
      falseNegatives: ["Chief of Staff"],
    });
  });

  it("finds gold items with a condition that the skip list would skip", () => {
    const q = {
      ...gq([{ type: "other_required", requiredAnswer: "yes" }], "Portfolio"),
      fieldType: "text" as const,
    };
    expect(skipListConflicts([q, gq([], "GitHub")])).toEqual([
      { id: "Portfolio", text: "Portfolio", rule: "portfolio" },
    ]);
  });

  it("typeSet sorts and de-duplicates", () => {
    expect(typeSet([{ type: "b" }, { type: "a" }, { type: "b" }])).toEqual(["a", "b"]);
    expect(typeSet(null)).toEqual([]);
  });
});

describe("evaluateGate", () => {
  const good = (): EvalScores => ({
    questions: {
      n: 100,
      correct: 92,
      accuracy: 0.92,
      perType: {
        sponsorship: { n: 20, correct: 17, accuracy: 0.85, gated: true },
        clearance: { n: 5, correct: 1, accuracy: 0.2, gated: false },
      },
      keyFields: { compared: 100, matched: 86, accuracy: 0.86 },
      statuses: { classified: 100, needs_review: 0, pending: 0 },
      failures: [],
      mistakes: [],
    },
    descriptions: null,
    prefilter: { sentences: 100, kept: 96, recall: 0.96, missed: [] },
    language: { n: 30, correct: 29, accuracy: 29 / 30, wrong: [] },
    titles: null,
    skipConflicts: [],
  });

  it("passes when every gated metric meets its threshold; ungated types do not count", () => {
    expect(evaluateGate(good(), [])).toEqual({
      passed: true,
      provisional: false,
      failures: [],
      provisionalReasons: [],
    });
  });

  it.each<[string, (s: EvalScores) => void, RegExp]>([
    [
      "type accuracy below 90%",
      (s) => {
        if (s.questions) s.questions.accuracy = 0.89;
      },
      /type accuracy/,
    ],
    [
      "a gated type below 80%",
      (s) => {
        if (s.questions?.perType.sponsorship) s.questions.perType.sponsorship.accuracy = 0.79;
      },
      /sponsorship/,
    ],
    [
      "key fields below 85%",
      (s) => {
        if (s.questions) s.questions.keyFields.accuracy = 0.84;
      },
      /key fields/,
    ],
    [
      "pre-filter recall below 95%",
      (s) => {
        if (s.prefilter) s.prefilter.recall = 0.94;
      },
      /pre-filter/,
    ],
    [
      "language below 95%",
      (s) => {
        if (s.language) s.language.accuracy = 0.9;
      },
      /language/,
    ],
    [
      "a skip-list conflict",
      (s) => void s.skipConflicts.push({ id: "x", text: "x", rule: "blog" }),
      /skip list/,
    ],
  ])("fails on %s", (_n, edit, re) => {
    const s = good();
    edit(s);
    const g = evaluateGate(s, []);
    expect(g.passed).toBe(false);
    expect(g.failures.join()).toMatch(re);
  });

  it("is provisional while rows are unreviewed or parts were not measured", () => {
    expect(evaluateGate(good(), ["3 of 300 rows are not reviewed yet"])).toMatchObject({
      passed: true,
      provisional: true,
    });
    expect(evaluateGate({ ...good(), questions: null }, [])).toMatchObject({ provisional: true });
  });
});

describe("calibrate", () => {
  it("finds the lowest threshold at which accepted items are at least 95% correct", () => {
    const items = [
      { confidence: 0.5, correct: false },
      { confidence: 0.6, correct: false },
      { confidence: 0.7, correct: true },
      ...Array.from({ length: 19 }, () => ({ confidence: 0.8, correct: true })),
      { confidence: 0.9, correct: false },
      ...Array.from({ length: 20 }, () => ({ confidence: 0.95, correct: true })),
    ];
    const c = calibrate(items);
    // ≥ 0.6: 40/42 = 95.2% → 0.6 is the lowest; ≥ 0.5: 40/43 = 93%.
    expect(c.threshold).toBe(0.6);
    expect(c.accepted).toBe(42);
    expect(c.accuracy).toBeCloseTo(40 / 42, 10);
    expect(c.coverage).toBeCloseTo(42 / 43, 10);
  });

  it("returns null when nothing reaches the target", () => {
    expect(calibrate([{ confidence: 0.9, correct: false }]).threshold).toBeNull();
    expect(calibrate([]).threshold).toBeNull();
  });
});
