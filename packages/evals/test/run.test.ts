/** The runner: data loading, --live recording, --recorded replay, PASSED and exit codes (§8.3). */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DESCRIPTION_PROMPT_VERSION, QUESTION_PROMPT_VERSION } from "@qualifly/knockouts";
import {
  createFakeSettings,
  createFakeUsageStore,
  createGuardedLlmClient,
  type LlmTransport,
} from "@qualifly/platform";
import { afterEach, describe, expect, it } from "vitest";
import { GoldQuestion, loadGoldSets, parseJsonl } from "../src/data";
import { hasPassed, passedFilePath } from "../src/recording";
import { parseArgs, type RunOptions, runEval } from "../src/run";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const tiny = { questions: 1, descriptions: 1, titles: 1, language: 1 };
const temps: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "evals-"));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake live model that answers the synthetic fixtures correctly. */
function fakeLive(opts: { wrong?: boolean } = {}) {
  const calls: string[] = [];
  const transport: LlmTransport = {
    async complete(req) {
      calls.push(req.prompt);
      const p = req.prompt;
      let out: object;
      if (req.system.includes("job application form questions")) {
        if (p.includes("sponsorship"))
          out = {
            isScreening: true,
            conditions: [{ type: "sponsorship", sponsorshipAvailable: null }],
            confidence: 0.95,
            note: null,
          };
        else if (p.includes("authorized"))
          out = opts.wrong
            ? {
                isScreening: true,
                conditions: [{ type: "sponsorship", sponsorshipAvailable: null }],
                confidence: 0.9,
                note: null,
              }
            : {
                isScreening: true,
                conditions: [{ type: "work_authorization", countries: ["United States"], mode: "any" }],
                confidence: 0.9,
                note: null,
              };
        else if (p.includes("reside"))
          out = {
            isScreening: true,
            conditions: [
              {
                type: "location",
                allowed: { countries: ["United States"], regions: [], subdivisions: [] },
                excludedCountries: [],
              },
            ],
            confidence: 0.85,
            note: null,
          };
        else if (p.includes("5+ years"))
          out = {
            isScreening: true,
            conditions: [{ type: "min_experience", years: 5, skill: "professional software engineering" }],
            confidence: 0.9,
            note: null,
          };
        else out = { isScreening: false, conditions: [], confidence: 0.9, note: null };
      } else {
        const requirements = [];
        if (p.includes("authorized"))
          requirements.push({
            quote: "You must be authorized to work in the United States.",
            strength: "required",
            conditions: [{ type: "work_authorization", countries: ["United States"], mode: "any" }],
            confidence: 0.9,
          });
        if (p.includes("5+ years"))
          requirements.push({
            quote: "5+ years of backend experience required.",
            strength: "required",
            conditions: [{ type: "min_experience", years: 5, skill: "backend" }],
            confidence: 0.9,
          });
        out = { requirements };
      }
      return { text: JSON.stringify(out), inputTokens: 100, outputTokens: 20, model: req.model };
    },
  };
  const usage = createFakeUsageStore();
  const client = createGuardedLlmClient({ transport, usage, settings: createFakeSettings() });
  return { calls, liveClient: async () => ({ client, costUsd: () => usage.monthToDateCostUsd(new Date()) }) };
}

const base = (over: Partial<RunOptions> = {}): RunOptions => ({
  mode: "recorded",
  dataDir: FIXTURES,
  recordedDir: tmp(),
  reportPath: null,
  threshold: 0.7,
  minSizes: tiny,
  ...over,
});

describe("data files", () => {
  it("loads the synthetic fixtures, skipping comment lines, and ids default to line numbers", () => {
    const g = loadGoldSets(FIXTURES);
    expect(g.questions.rows).toHaveLength(6);
    expect(g.descriptions.rows).toHaveLength(2);
    expect(g.titles.rows[0]?.id).toBe("t-2");
    expect(g.language.rows).toHaveLength(2);
    expect(
      [g.questions, g.descriptions, g.titles, g.language].every((s) => s.exists && s.errors.length === 0),
    ).toBe(true);
  });

  it("reports malformed lines with their numbers", () => {
    const r = parseJsonl(
      '{"text":"x"}\nnot json\n\n{"text":"Q","fieldType":"text","options":null,"isScreening":false,"conditions":[]}',
      GoldQuestion,
      "q",
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ id: "q-4", reviewed: false });
    expect(r.errors).toEqual([expect.stringMatching(/^line 1: fieldType/), "line 2: not valid JSON"]);
  });
});

describe("runEval", () => {
  it("exits 0 with a clear message when there is no gold data", async () => {
    const empty = tmp();
    writeFileSync(join(empty, "gold-questions.jsonl"), "");
    const r = await runEval(base({ dataDir: empty }));
    expect(r).toMatchObject({ exitCode: 0, report: null });
    expect(r.message).toMatch(/No gold data.*gold-questions.jsonl: empty.*language.jsonl: missing/);
  });

  it("exits 1 on malformed gold data", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "gold-titles.jsonl"), '{"title":"x","isIt":false,"track":"backend"}\n');
    const r = await runEval(base({ dataDir: dir }));
    expect(r.exitCode).toBe(1);
    expect(r.message).toMatch(/gold-titles.jsonl line 1/);
  });

  it("scores the code-only parts and explains the skipped LLM parts when no recordings exist yet", async () => {
    const r = await runEval(base());
    expect(r.exitCode).toBe(0);
    expect(r.scores?.questions).toBeNull();
    expect(r.scores?.prefilter).toMatchObject({ sentences: 2, kept: 2, recall: 1 });
    expect(r.scores?.language).toMatchObject({ accuracy: 1 });
    expect(r.scores?.titles).toMatchObject({ precision: 1, recall: 1 });
    expect(r.gate?.provisional).toBe(true);
    expect(r.report).toContain(`No recordings for prompt version ${QUESTION_PROMPT_VERSION}`);
  });

  it("--live records every call, writes report.md and PASSED; --recorded then replays with no live model", async () => {
    const recordedDir = tmp();
    const reportPath = join(tmp(), "report.md");
    const live = fakeLive();
    const r1 = await runEval(
      base({
        mode: "live",
        recordedDir,
        reportPath,
        liveClient: live.liveClient,
        now: () => new Date("2026-12-19T12:00:00Z"),
      }),
    );
    expect(r1.message).toBe("Gate passed");
    expect(r1.exitCode).toBe(0);
    expect(r1.scores?.questions).toMatchObject({ n: 6, correct: 6, accuracy: 1 });
    expect(r1.scores?.descriptions).toMatchObject({ recall: 1, precision: 1 });
    expect(r1.calibration?.threshold).toBe(0.85);
    expect(r1.calibration?.accepted).toBe(5); // Haiku first-pass answers of the five LLM-classified questions
    // LinkedIn is skipped by code; d2 has no candidate sentence: neither reaches the model.
    expect(live.calls).toHaveLength(5 + 1);
    expect(readFileSync(reportPath, "utf8")).toContain("✅ **Gate passed**");
    expect(
      readdirSync(join(recordedDir, QUESTION_PROMPT_VERSION)).filter((f) => f.endsWith(".json")),
    ).toHaveLength(6);
    expect(hasPassed([QUESTION_PROMPT_VERSION, DESCRIPTION_PROMPT_VERSION], recordedDir)).toBe(true);
    expect(
      JSON.parse(readFileSync(passedFilePath(QUESTION_PROMPT_VERSION, recordedDir), "utf8")),
    ).toMatchObject({
      date: "2026-12-19T12:00:00.000Z",
      scores: { typeAccuracy: 1 },
    });

    const r2 = await runEval(base({ recordedDir }));
    expect(r2.exitCode).toBe(0);
    expect(r2.scores?.questions).toEqual(r1.scores?.questions);
    expect(r2.scores?.descriptions).toEqual(r1.scores?.descriptions);

    // A missing recording fails the replay.
    const files = readdirSync(join(recordedDir, DESCRIPTION_PROMPT_VERSION)).filter((f) =>
      f.endsWith(".json"),
    );
    rmSync(join(recordedDir, DESCRIPTION_PROMPT_VERSION, files[0] as string));
    const r3 = await runEval(base({ recordedDir }));
    expect(r3.exitCode).toBe(1);
    expect(r3.message).toMatch(/recording\(s\) missing/);
  });

  it("calibrates on Haiku's first-pass answers, not on Sonnet's", async () => {
    const calls: Array<{ model: string }> = [];
    const transport: LlmTransport = {
      async complete(req) {
        calls.push({ model: req.model });
        const haiku = req.model.includes("haiku");
        const out = req.system.includes("job application form questions")
          ? req.prompt.includes("sponsorship")
            ? // Haiku is unsure and wrong; Sonnet is sure and right.
              haiku
              ? {
                  isScreening: true,
                  conditions: [{ type: "other_required", requiredAnswer: "yes" }],
                  confidence: 0.3,
                  note: null,
                }
              : {
                  isScreening: true,
                  conditions: [{ type: "sponsorship", sponsorshipAvailable: null }],
                  confidence: 0.99,
                  note: null,
                }
            : { isScreening: false, conditions: [], confidence: 0.9, note: null }
          : { requirements: [] };
        return { text: JSON.stringify(out), inputTokens: 1, outputTokens: 1, model: req.model };
      },
    };
    const client = createGuardedLlmClient({
      transport,
      usage: createFakeUsageStore(),
      settings: createFakeSettings(),
    });
    const r = await runEval(base({ mode: "live", escalate: true, liveClient: async () => ({ client }) }));
    const low = r.calibration?.curve.find((c) => c.threshold === 0.3);
    expect(low).toBeDefined();
    expect(r.calibration?.curve.some((c) => c.threshold === 0.99)).toBe(false);
    expect(calls.some((c) => c.model.includes("sonnet"))).toBe(true);
  });

  it("does not write PASSED while rows are unreviewed, and does not block", async () => {
    const dataDir = tmp();
    cpSync(FIXTURES, dataDir, { recursive: true });
    const q = join(dataDir, "gold-questions.jsonl");
    const lines = readFileSync(q, "utf8").split("\n");
    writeFileSync(
      q,
      lines
        .map((l) => (l.includes('"id":"q6"') ? l.replace('"reviewed":true', '"reviewed":false') : l))
        .join("\n"),
    );
    const recordedDir = tmp();
    const r = await runEval(base({ mode: "live", dataDir, recordedDir, liveClient: fakeLive().liveClient }));
    expect(r.exitCode).toBe(0);
    expect(r.gate).toMatchObject({ passed: true, provisional: true });
    expect(r.message).toMatch(/Provisional/);
    expect(existsSync(passedFilePath(QUESTION_PROMPT_VERSION, recordedDir))).toBe(false);
  });

  it("exits 1 below the gate on a fully reviewed set, and 0 (provisional) on the spec sizes", async () => {
    const live = fakeLive({ wrong: true });
    const r = await runEval(base({ mode: "live", liveClient: live.liveClient }));
    expect(r.exitCode).toBe(1);
    expect(r.message).toMatch(/Below the gate: type accuracy 83.3%/);
    const provisional = await runEval(
      base({ mode: "live", liveClient: fakeLive({ wrong: true }).liveClient, minSizes: undefined }),
    );
    expect(provisional.exitCode).toBe(0);
    expect(provisional.gate?.provisionalReasons.join()).toMatch(/at least 300/);
  });
});

describe("parseArgs", () => {
  it("needs exactly one mode and validates options", () => {
    expect(parseArgs(["--recorded"])).toMatchObject({ mode: "recorded", threshold: 0.55 });
    expect(parseArgs(["--live", "--threshold", "0.8", "--no-report"])).toMatchObject({
      mode: "live",
      threshold: 0.8,
      reportPath: null,
    });
    expect(() => parseArgs([])).toThrow(/--recorded or --live/);
    expect(() => parseArgs(["--recorded", "--live"])).toThrow();
    expect(() => parseArgs(["--recorded", "--threshold", "2"])).toThrow();
    expect(() => parseArgs(["--fast"])).toThrow(/Unknown/);
  });
});

describe("fill mode (D42)", () => {
  it("replays recorded calls for free and sends only new or changed calls to the live client", async () => {
    const { z } = await import("zod");
    const { fillClient, promptHash } = await import("../src/recording");
    const schema = z.object({ ok: z.boolean() });
    const req = (prompt: string) => ({
      purpose: "classify_question",
      model: "small" as const,
      system: "S",
      prompt,
      schema,
      maxOutputTokens: 10,
    });
    let liveCalls = 0;
    const live = {
      completeJsonWithMeta: async () => {
        liveCalls++;
        return { value: { ok: false }, model: "live-model" };
      },
      completeJson: async () => ({ ok: false }),
    } as unknown as Parameters<typeof fillClient>[1];
    const existing = {
      promptVersion: "v",
      kind: "question" as const,
      itemId: "q1",
      calls: [
        {
          purpose: "classify_question",
          model: "small" as const,
          promptHash: await promptHash("S", "recorded"),
          response: { ok: true },
          modelId: "claude-haiku-5-5",
          error: null,
        },
      ],
    };
    const calls: Parameters<typeof fillClient>[2] = [];
    const counter = { live: 0 };
    const client = fillClient(existing, live, calls, counter);

    expect(await client.completeJsonWithMeta(req("recorded"))).toEqual({
      value: { ok: true },
      model: "claude-haiku-5-5",
    });
    expect(liveCalls).toBe(0);
    expect(await client.completeJsonWithMeta(req("changed"))).toEqual({
      value: { ok: false },
      model: "live-model",
    });
    expect(liveCalls).toBe(1);
    expect(counter.live).toBe(1);
    expect(calls).toHaveLength(2);

    // A recorded failure replays as the same failure, without a paid call.
    const failed = {
      ...existing,
      calls: [
        {
          ...existing.calls[0],
          promptHash: await promptHash("S", "failed"),
          response: null,
          error: "LLM response was not valid JSON",
        },
      ],
    };
    const failClient = fillClient(failed as Parameters<typeof fillClient>[0], live, [], counter);
    await expect(failClient.completeJsonWithMeta(req("failed"))).rejects.toThrow(/not valid JSON/);
    expect(liveCalls).toBe(1);
  });

  it("parses --full only with --live", () => {
    expect(parseArgs(["--live", "--full"])).toMatchObject({ mode: "live", full: true });
    expect(parseArgs(["--live"])).toMatchObject({ mode: "live", full: false });
    expect(() => parseArgs(["--recorded", "--full"])).toThrow(/--full goes with --live/);
  });
});

describe("mergeCalls (D42)", () => {
  it("keeps every earlier call in place, replaces redone ones and appends new ones", async () => {
    const { mergeCalls } = await import("../src/recording");
    const call = (promptHash: string, response: unknown, error: string | null = null) => ({
      purpose: "p",
      model: "small" as const,
      promptHash,
      response,
      modelId: "m",
      error,
    });
    const existing = {
      promptVersion: "v",
      kind: "question" as const,
      itemId: "q",
      calls: [call("a", 1), call("b", null, "LLM failed"), call("c", 3)],
    };
    expect(mergeCalls(existing, [call("a", 1), call("b", 2), call("d", 4)])).toEqual([
      call("a", 1),
      call("b", 2),
      call("c", 3),
      call("d", 4),
    ]);
    expect(mergeCalls(existing, [])).toEqual(existing.calls);
    expect(mergeCalls(null, [call("a", 1)])).toEqual([call("a", 1)]);
  });
});

describe("recording key: model and request settings", () => {
  it("replays only answers from the model now configured for the tier, with the same request settings", async () => {
    const { callMatches, findCall, promptHash, requestHash } = await import("../src/recording");
    const req = { purpose: "p", model: "small" as const, maxOutputTokens: 1200, cacheSystem: true };
    const hashes = { prompt: await promptHash("S", "P"), request: await requestHash(req) };
    const call = (over: Record<string, unknown> = {}) => ({
      purpose: "p",
      model: "small" as const,
      promptHash: hashes.prompt,
      response: {},
      modelId: "claude-haiku-5-5",
      error: null,
      ...over,
    });
    expect(callMatches(call(), req, hashes)).toBe(true); // older recording without settings
    expect(callMatches(call({ modelId: "claude-haiku-6" }), req, hashes)).toBe(false); // another model
    expect(
      callMatches(call({ modelId: "claude-haiku-6" }), req, hashes, { small: "claude-haiku-6", large: "x" }),
    ).toBe(true);
    expect(
      callMatches(call({ requestHash: await requestHash({ ...req, maxOutputTokens: 600 }) }), req, hashes),
    ).toBe(false); // another output-token limit
    expect(callMatches(call({ modelId: null, error: "failed" }), req, hashes)).toBe(true); // replays as the failure
    const exact = call({ requestHash: hashes.request, response: { exact: true } });
    expect(findCall([call(), exact], req, hashes)).toBe(exact);
  });
});
