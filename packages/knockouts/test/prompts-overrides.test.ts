/** Prompts (§7.11), overrides (§5.6, §7.8) and portability (§10). */
import { readdirSync, readFileSync } from "node:fs";
import { KnockoutType } from "@qualifly/core";
import { describe, expect, it } from "vitest";
import { loadOverrides, overrideConditions, parseOverrides } from "../src/overrides";
import {
  DESCRIPTION_SYSTEM_PROMPT,
  PROMPT_VERSION as DESCRIPTION_VERSION,
  renderDescriptionPrompt,
} from "../src/prompts/description";
import {
  MAX_OPTIONS,
  QUESTION_SYSTEM_PROMPT,
  PROMPT_VERSION as QUESTION_VERSION,
  renderQuestionPrompt,
} from "../src/prompts/question";

/** Rough token count: about 4 characters per token for English text. */
const roughTokens = (s: string) => Math.ceil(s.length / 4);

describe("system prompts", () => {
  it.each([
    ["question", QUESTION_SYSTEM_PROMPT],
    ["description", DESCRIPTION_SYSTEM_PROMPT],
  ])(
    "the %s prompt is longer than 512 tokens (cacheable) and names every type with examples",
    (_n, prompt) => {
      expect(roughTokens(prompt)).toBeGreaterThan(512);
      expect(prompt.split(/\s+/).length).toBeGreaterThan(512 / 1.5);
      for (const t of KnockoutType.options) expect(prompt).toContain(`${t} —`);
      expect((prompt.match(/Examples: /g) ?? []).length).toBe(13);
      expect(prompt).toContain('sponsorshipAvailable":null');
      expect(prompt).toContain("I am not located in the United States");
      expect(prompt).toContain("Copy places exactly as written");
      expect(prompt).toContain("not requirements");
    },
  );

  it("adds the question-only and description-only rules", () => {
    expect(QUESTION_SYSTEM_PROMPT).toContain("isScreening is false");
    expect(DESCRIPTION_SYSTEM_PROMPT).toContain("Name each sentence by its number");
    expect(DESCRIPTION_SYSTEM_PROMPT).toContain("One requirement per sentence");
    expect(DESCRIPTION_SYSTEM_PROMPT).toContain("At most 20 requirements");
  });

  it("exports dated prompt versions", () => {
    expect(QUESTION_VERSION).toMatch(/^question-\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(DESCRIPTION_VERSION).toMatch(/^description-\d{4}-\d{2}-\d{2}\.\d+$/);
  });
});

describe("user messages", () => {
  it("renders label, required flag, field type and options", () => {
    expect(
      renderQuestionPrompt({
        text: "Do you\n need sponsorship?",
        required: true,
        fieldType: "single_select",
        options: ["Yes", "No"],
      }),
    ).toBe(
      "Label: Do you need sponsorship?\nRequired: yes\nField type: single_select\nOptions (2): Yes | No",
    );
    expect(renderQuestionPrompt({ text: "Name", required: null, fieldType: "text", options: null })).toBe(
      "Label: Name\nField type: text",
    );
  });

  it("sends at most 80 options, with the count and how many were cut", () => {
    const options = Array.from({ length: 300 }, (_, i) => `Country ${i}`);
    const p = renderQuestionPrompt({
      text: "Country of residence",
      required: true,
      fieldType: "single_select",
      options,
    });
    expect(p).toContain("Options (300): Country 0 | ");
    expect(p).toContain(`Country ${MAX_OPTIONS - 1} | …and 220 more`);
    expect(p).not.toContain(`Country ${MAX_OPTIONS} |`);
  });

  it("numbers description sentences from 1", () => {
    expect(renderDescriptionPrompt(["A.", "B."])).toBe("1. A.\n2. B.");
  });
});

const valid = {
  textHash: "abc",
  source: "form",
  text: "Do you require sponsorship?",
  isScreening: true,
  conditions: [
    { type: "sponsorship", sponsorshipAvailable: null, source: "form", sourceText: "x", confidence: 1 },
  ],
  note: "Decided by Osama",
  decidedAt: "2026-12-19",
};

describe("overrides", () => {
  it("the checked-in overrides.json is valid", () => {
    expect(Array.isArray(loadOverrides())).toBe(true);
  });

  it("parses a valid file", () => {
    expect(parseOverrides([valid])).toHaveLength(1);
  });

  it.each([
    ["not an array", { a: 1 }],
    ["bad condition", [{ ...valid, conditions: [{ type: "sponsorship" }] }]],
    ["bad date", [{ ...valid, decidedAt: "19/12/2026" }]],
    ["unknown source", [{ ...valid, source: "email" }]],
    ["duplicate entry", [valid, valid]],
    ["non-screening with conditions", [{ ...valid, isScreening: false }]],
  ])("rejects %s with CONFIG_INVALID", (_name, data) => {
    expect(() => parseOverrides(data)).toThrow(expect.objectContaining({ code: "CONFIG_INVALID" }));
  });

  it("rewrites source text and confidence from the stored question", () => {
    const [o] = parseOverrides([valid]);
    expect(overrideConditions(o as NonNullable<typeof o>, "Do you  require sponsorship?")).toEqual([
      expect.objectContaining({ sourceText: "Do you require sponsorship?", confidence: 1, source: "form" }),
    ]);
  });
});

describe("portability (§10)", () => {
  it("src imports no Node-only module", () => {
    const dir = new URL("../src/", import.meta.url);
    const files = readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".ts"));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const text = readFileSync(new URL(String(f), dir), "utf8");
      expect(text, String(f)).not.toMatch(/from\s+["'](node:|fs|path|os|child_process)/);
    }
  });
});
