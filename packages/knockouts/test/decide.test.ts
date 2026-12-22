/** Routing of §7.4 and §7.5 with a scripted LLM behind the real budget guard (no database). */
import { AppError } from "@qualifly/core";
import { createFakeSettings } from "@qualifly/platform";
import { describe, expect, it } from "vitest";
import { decideContext, decideQuestion } from "../src/classify-question";
import { decideDescription } from "../src/extract-description";
import { parseOverrides } from "../src/overrides";
import { PROMPT_VERSION as QUESTION_VERSION } from "../src/prompts/question";
import type { QuestionRow } from "../src/types";
import {
  englishDescription,
  qResult,
  type Responder,
  SPONSORSHIP,
  scriptedLlm,
  US_LOCATION,
} from "./helpers";

const question = (text: string, extra: Partial<QuestionRow> = {}): QuestionRow => ({
  id: "q1",
  textHash: "hash-1",
  text,
  source: "form",
  fieldType: "single_select",
  options: [{ label: "Yes" }, { label: "No" }],
  status: "pending",
  method: null,
  attempts: 0,
  required: true,
  ...extra,
});

// Escalation on, so the Sonnet path stays covered; production runs with it off (D44, see "without escalation").
function setup(respond: Responder, overrides: unknown[] = [], escalate = true) {
  const llm = scriptedLlm(respond);
  const ctx = decideContext({ llm: llm.client }, 0.7, parseOverrides(overrides), escalate);
  return { ...llm, ctx };
}

const req = (quote: string, conditions: object[], confidence: number, strength = "required") => ({
  quote,
  strength,
  conditions,
  confidence,
});
const WA_US = { type: "work_authorization", countries: ["United States"], mode: "any" };
const years = (n: number) => ({ type: "min_experience", years: n, skill: null });

describe("decideQuestion (§7.4)", () => {
  const sponsorship = question(
    "Do you now or will you in the future require visa sponsorship to work in the US?",
  );

  it("accepts Haiku at or above the threshold, with caching and 1,200 output tokens (no temperature: the 5.5 models reject it)", async () => {
    const { ctx, calls } = setup(() => qResult([SPONSORSHIP], 0.7));
    const d = await decideQuestion(ctx, sponsorship);
    expect(d).toMatchObject({
      status: "classified",
      method: "llm_small",
      model: "claude-haiku-5-5",
      promptVersion: QUESTION_VERSION,
      escalated: false,
      llmCalls: 1,
      confidence: 0.7,
    });
    expect(d.conditions).toEqual([
      expect.objectContaining({
        type: "sponsorship",
        sponsorshipAvailable: null,
        source: "form",
        sourceText: sponsorship.text,
      }),
    ]);
    expect(calls).toEqual([
      expect.objectContaining({
        tier: "small",
        kind: "question",
        cacheSystem: true,
        maxOutputTokens: 1200,
      }),
    ]);
    expect(calls[0]?.prompt).toContain("Options (2): Yes | No");
    expect(calls[0]?.prompt).toContain("Required: yes");
  });

  it("escalates below the threshold to Sonnet with the same prompt, and accepts it", async () => {
    const { ctx, calls } = setup((c) =>
      c.tier === "small" ? qResult([SPONSORSHIP], 0.5) : qResult([SPONSORSHIP], 0.9),
    );
    const d = await decideQuestion(ctx, sponsorship);
    expect(d).toMatchObject({
      status: "classified",
      method: "llm_large",
      model: "claude-sonnet-5-5",
      escalated: true,
      llmCalls: 2,
    });
    expect(calls.map((c) => c.tier)).toEqual(["small", "large"]);
    expect(calls[1]?.prompt).toBe(calls[0]?.prompt);
    expect(calls[1]?.system).toBe(calls[0]?.system);
  });

  it("sends a question to review when Sonnet is still unsure, keeping Sonnet's result", async () => {
    const { ctx } = setup((c) => qResult([US_LOCATION], c.tier === "small" ? 0.4 : 0.6));
    const d = await decideQuestion(ctx, question("Where do you live?"));
    expect(d).toMatchObject({ status: "needs_review", method: "llm_large", confidence: 0.6 });
    expect(d.conditions?.[0]).toMatchObject({ type: "location", allowedCountries: ["US"] });
  });

  it("caps an unknown subdivision so it escalates, then reviews", async () => {
    const london = {
      type: "location",
      allowed: { countries: ["United Kingdom"], regions: [], subdivisions: ["Greater London"] },
      excludedCountries: [],
    };
    const { ctx, calls } = setup(() => qResult([london], 0.95));
    const d = await decideQuestion(
      ctx,
      question(
        "Where do you currently reside? This position requires candidates to be based in Greater London.",
        {
          options: [
            { label: "Greater London" },
            { label: "Elsewhere in the United Kingdom" },
            { label: "Outside the United Kingdom" },
          ],
        },
      ),
    );
    expect(calls).toHaveLength(2);
    expect(d).toMatchObject({ status: "needs_review", confidence: 0.69 });
  });

  it("treats a provider error, invalid JSON twice or a mapping failure as a failed attempt", async () => {
    const provider = setup(() => new Error("overloaded"));
    expect(await decideQuestion(provider.ctx, sponsorship)).toMatchObject({
      status: "pending",
      error: expect.stringContaining("overloaded"),
      mappingFailure: false,
    });

    const badJson = setup(() => "not json");
    expect(await decideQuestion(badJson.ctx, sponsorship)).toMatchObject({
      status: "pending",
      error: expect.any(String),
    });
    expect(badJson.calls).toHaveLength(2); // the client's one retry

    const unmapped = setup(() =>
      qResult(
        [{ ...US_LOCATION, allowed: { countries: ["Atlantis"], regions: [], subdivisions: [] } }],
        0.99,
      ),
    );
    const d = await decideQuestion(unmapped.ctx, sponsorship);
    expect(d).toMatchObject({
      status: "pending",
      mappingFailure: true,
      error: expect.stringContaining("Atlantis"),
    });
    expect(unmapped.calls).toHaveLength(1); // a mapping failure is not escalated

    const contradiction = setup(() => qResult([SPONSORSHIP], 0.99, false));
    expect(await decideQuestion(contradiction.ctx, sponsorship)).toMatchObject({
      status: "pending",
      mappingFailure: true,
    });
  });

  it("a failed Sonnet call is a failed attempt too", async () => {
    const { ctx } = setup((c) => (c.tier === "small" ? qResult([SPONSORSHIP], 0.3) : new Error("timeout")));
    expect(await decideQuestion(ctx, sponsorship)).toMatchObject({
      status: "pending",
      escalated: true,
      error: expect.any(String),
    });
  });

  it("applies an override before the skip list and the LLM", async () => {
    const override = {
      textHash: "hash-1",
      source: "form",
      text: "LinkedIn Profile",
      isScreening: true,
      conditions: [
        {
          type: "other_required",
          questionText: "x",
          requiredAnswer: "yes",
          source: "form",
          sourceText: "x",
          confidence: 0.2,
        },
      ],
      note: "test",
      decidedAt: "2026-12-19",
    };
    const { ctx, calls } = setup(() => qResult([], 0.9), [override]);
    const d = await decideQuestion(ctx, question("LinkedIn Profile", { fieldType: "text", options: null }));
    expect(d).toMatchObject({ status: "classified", method: "override", confidence: 1 });
    expect(d.conditions?.[0]).toMatchObject({
      sourceText: "LinkedIn Profile",
      questionText: "LinkedIn Profile",
      confidence: 1,
    });
    expect(calls).toHaveLength(0);
  });

  it("skips free-text non-screening questions without a call", async () => {
    const { ctx, calls } = setup(() => qResult([], 0.9));
    expect(
      await decideQuestion(ctx, question("LinkedIn Profile", { fieldType: "text", options: null })),
    ).toMatchObject({
      status: "classified",
      method: "skip_rule",
      conditions: [],
      confidence: 1,
      skipRule: "linkedin",
    });
    expect(calls).toHaveLength(0);
  });

  it("passes budget stops through to the caller", async () => {
    const paused = scriptedLlm(() => qResult([SPONSORSHIP], 0.9), {
      settings: createFakeSettings({ "llm.paused": true }),
    });
    await expect(
      decideQuestion(decideContext({ llm: paused.client }, 0.7, []), sponsorship),
    ).rejects.toMatchObject({
      code: "LLM_PAUSED",
    });
    const capped = scriptedLlm(() => qResult([SPONSORSHIP], 0.9), {
      settings: createFakeSettings({ "llm.monthly_cap_usd": 0 }),
    });
    const err = await decideQuestion(decideContext({ llm: capped.client }, 0.7, []), sponsorship).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: "LLM_BUDGET_EXHAUSTED" });
  });

  it("sends at most 80 of 300 options", async () => {
    const { ctx, calls } = setup(() => qResult([], 0.9, true));
    await decideQuestion(
      ctx,
      question("What is your current country of residence?", {
        options: Array.from({ length: 300 }, (_, i) => ({ label: `Country ${i}` })),
      }),
    );
    expect(calls[0]?.prompt).toContain("Options (300):");
    expect(calls[0]?.prompt).toContain("…and 220 more");
  });
});

const AUTH = "You must be authorized to work in the United States.";
const YEARS = "5+ years of backend experience required, 7 preferred.";
const NICE = "Experience with Terraform is a plus and a certification is nice to have.";
const LONDON = "This role requires you to be based in Greater London, UK or within commuting distance.";

describe("decideDescription (§7.5)", () => {
  const description = englishDescription(AUTH, YEARS, NICE);

  it("makes no call when the pre-filter keeps nothing", async () => {
    const { ctx, calls } = setup(() => ({ requirements: [] }));
    const d = await decideDescription(ctx, englishDescription());
    expect(d).toMatchObject({ kind: "no_candidates", requirements: [], llmCalls: 0 });
    expect(calls).toHaveLength(0);
  });

  it("keeps only exact quotes of required items, with caching and 1,500 output tokens", async () => {
    const { ctx, calls } = setup(() => ({
      requirements: [
        req(AUTH, [WA_US], 0.95),
        req("5+ years of backend experience required", [{ ...years(5), skill: "backend" }], 0.9),
        req("You must be a US citizen.", [WA_US], 0.99),
        req(
          "a certification is nice to have",
          [{ type: "certification", names: ["AWS"], mode: "any" }],
          0.9,
          "preferred",
        ),
        req(AUTH, [{ type: "language", language: "Elvish", minLevel: null }], 0.9),
      ],
    }));
    const d = await decideDescription(ctx, description);
    expect(d).toMatchObject({
      kind: "extracted",
      quoteRejected: 1,
      droppedPreferred: 1,
      mappingFailures: 1,
      llmCalls: 1,
    });
    expect(d.requirements.map((r) => [r.text, r.status, r.method])).toEqual([
      [AUTH, "classified", "llm_small"],
      [YEARS, "classified", "llm_small"],
    ]);
    expect(d.requirements[1]?.conditions?.[0]).toMatchObject({
      type: "min_experience",
      years: 5,
      source: "description",
      sourceText: YEARS,
    });
    expect(calls).toEqual([
      expect.objectContaining({
        tier: "small",
        kind: "description",
        cacheSystem: true,
        maxOutputTokens: 1500,
      }),
    ]);
    expect(calls[0]?.prompt).toContain(`1. ${AUTH}`);
    expect(calls[0]?.prompt).not.toContain("We value clear writing");
  });

  it("re-sends a low-confidence requirement alone, as its single sentence, to Sonnet", async () => {
    const londonCond = {
      type: "location",
      allowed: { countries: ["UK"], regions: [], subdivisions: ["Greater London"] },
      excludedCountries: [],
    };
    const { ctx, calls } = setup((c) => {
      if (c.tier === "small")
        return {
          requirements: [req(AUTH, [WA_US], 0.5), req("based in Greater London", [londonCond], 0.9)],
        };
      if (c.prompt.includes("authorized")) return { requirements: [req(AUTH, [WA_US], 0.92)] };
      return {
        requirements: [
          req(LONDON, [londonCond], 0.95),
          req(
            "within commuting distance",
            [{ type: "onsite", mode: "hybrid", locations: ["Greater London"] }],
            0.9,
          ),
        ],
      };
    });
    const d = await decideDescription(ctx, englishDescription(AUTH, LONDON));
    expect(calls.map((c) => [c.tier, c.prompt])).toEqual([
      ["small", `1. ${AUTH}\n2. ${LONDON}`],
      ["large", `1. ${AUTH}`],
      ["large", `1. ${LONDON}`],
    ]);
    expect(calls[1]?.maxOutputTokens).toBe(600);
    expect(d.escalated).toBe(2);
    expect(d.requirements.map((r) => [r.text, r.status, r.method])).toEqual([
      [AUTH, "classified", "llm_large"],
      [LONDON, "needs_review", "llm_large"],
    ]);
    // Stored by the whole sentence (D35), with every valid item Sonnet returned for it.
    expect(d.requirements[1]?.conditions).toEqual([
      expect.objectContaining({
        type: "location",
        sourceText: LONDON,
        allowedCountries: ["GB"],
        confidence: 0.69,
      }),
      expect.objectContaining({ type: "onsite", sourceText: LONDON, confidence: 0.69 }),
    ]);
  });

  it("stores the whole sentence for a partial quote and rejects places the sentence does not contain (D35)", async () => {
    const EU = "This role is remote within the EU or UK.";
    const remoteEu = {
      type: "location",
      allowed: { countries: [], regions: ["EU", "UK"], subdivisions: [] },
      excludedCountries: [],
    };
    const { ctx } = setup(() => ({
      requirements: [
        req("This role is remote", [remoteEu], 0.9),
        req(AUTH, [{ ...WA_US, countries: ["US"] }], 0.9),
      ],
    }));
    const d = await decideDescription(ctx, englishDescription(EU, AUTH));
    expect(d.requirements.map((r) => r.text)).toEqual([EU]);
    expect(d.requirements[0]?.conditions?.[0]).toMatchObject({
      sourceText: EU,
      allowedRegions: ["EU", "UK"],
    });
    expect(d.quoteRejected).toBe(1); // "US" is not in the authorization sentence ("must" does not count)
  });

  it("merges several first-pass items of one sentence into one row", async () => {
    const { ctx } = setup(() => ({
      requirements: [
        req("You must be authorized to work in the United States", [WA_US], 0.9),
        req(AUTH, [{ type: "sponsorship", sponsorshipAvailable: false }], 0.8),
      ],
    }));
    const d = await decideDescription(ctx, englishDescription(AUTH));
    expect(d.requirements).toHaveLength(1);
    expect(d.requirements[0]).toMatchObject({ text: AUTH, confidence: 0.8, status: "classified" });
    expect(d.requirements[0]?.conditions?.map((c) => c.type)).toEqual(["work_authorization", "sponsorship"]);
  });

  it("drops a requirement Sonnet calls preferred, and keeps the first guess for review when Sonnet fails", async () => {
    const preferred = setup((c) =>
      c.tier === "small"
        ? { requirements: [req(YEARS, [years(5)], 0.4)] }
        : { requirements: [req(YEARS, [years(7)], 0.9, "preferred")] },
    );
    const d = await decideDescription(preferred.ctx, englishDescription(YEARS));
    expect(d.requirements).toEqual([]);
    expect(d.droppedPreferred).toBe(1);

    const failing = setup((c) =>
      c.tier === "small" ? { requirements: [req(YEARS, [years(5)], 0.4)] } : new Error("overloaded"),
    );
    const d2 = await decideDescription(failing.ctx, englishDescription(YEARS));
    expect(d2.requirements).toEqual([
      expect.objectContaining({ status: "needs_review", method: "llm_small", confidence: 0.4 }),
    ]);
  });

  it("reports a failed first call as failed", async () => {
    const { ctx } = setup(() => new Error("down"));
    expect(await decideDescription(ctx, description)).toMatchObject({
      kind: "failed",
      error: expect.stringContaining("down"),
    });
  });
});

describe("without escalation (D44: the production default)", () => {
  const sponsorship = question(
    "Do you now or will you in the future require visa sponsorship to work in the US?",
  );

  it("sends a below-threshold question to review with Haiku's answer and makes no Sonnet call", async () => {
    const { ctx, calls } = setup(() => qResult([SPONSORSHIP], 0.5), [], false);
    const d = await decideQuestion(ctx, sponsorship);
    expect(d).toMatchObject({ status: "needs_review", method: "llm_small", escalated: false, llmCalls: 1 });
    expect(calls.map((c) => c.tier)).toEqual(["small"]);
  });

  it("stores a below-threshold requirement for review and makes no Sonnet call", async () => {
    const { ctx, calls } = setup(() => ({ requirements: [req(AUTH, [WA_US], 0.4)] }), [], false);
    const d = await decideDescription(ctx, englishDescription(AUTH));
    expect(d.escalated).toBe(0);
    expect(d.requirements).toMatchObject([{ status: "needs_review", method: "llm_small" }]);
    expect(calls.map((c) => c.tier)).toEqual(["small"]);
  });

  it("is off by default", async () => {
    const { SETTING_DEFAULTS } = await import("@qualifly/platform");
    expect(SETTING_DEFAULTS["llm.escalate"]).toBe(false);
    expect(decideContext({ llm: scriptedLlm(() => ({})).client }, 0.7, []).escalate).toBe(false);
  });
});

describe("sentence numbers instead of quotes (D45)", () => {
  it("takes the kept sentence by its number and rejects a number that is not there", async () => {
    const { ctx } = setup(
      () => ({
        requirements: [
          { sentence: 1, strength: "required", conditions: [WA_US], confidence: 0.95 },
          { sentence: 9, strength: "required", conditions: [WA_US], confidence: 0.95 },
        ],
      }),
      [],
      false,
    );
    const d = await decideDescription(ctx, englishDescription(AUTH));
    expect(d.requirements).toMatchObject([{ text: AUTH, status: "classified" }]);
    expect(d.quoteRejected).toBe(1);
  });

  it("asks for numbers, not copied text", async () => {
    const { DESCRIPTION_SYSTEM_PROMPT } = await import("../src/prompts/description");
    expect(DESCRIPTION_SYSTEM_PROMPT).toContain('"sentence": number');
    expect(DESCRIPTION_SYSTEM_PROMPT).not.toContain('"quote"');
  });
});
