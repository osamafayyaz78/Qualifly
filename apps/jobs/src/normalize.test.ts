import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KNOCKOUT_TAXONOMY_VERSION, newId, newShortId } from "@qualifly/core";
import { companies, createNodeDb, eq, jobRuns, postingQuestions, postings, questions } from "@qualifly/db";
import type { NormalizeStats } from "@qualifly/knockouts";
import {
  createFakeBlobStore,
  createFakeLlmClient,
  createFakeSettings,
  createLogger,
} from "@qualifly/platform";
import { afterAll, describe, expect, it } from "vitest";
import { commands } from "./commands";
import {
  buildLlmClient,
  makeNormalizeCommand,
  parseNormalizeArgs,
  renderNeedsReview,
} from "./commands/normalize";
import type { JobsEnv } from "./context";
import { runJob } from "./run-job";

const silent = createLogger({ write: () => {} });

describe("normalize command (unit)", () => {
  it("is registered", () => {
    expect(Object.keys(commands)).toContain("normalize");
  });

  it("parses --limit, --posting and --reclassify", () => {
    const id = "01a28cdc-c442-77d9-9971-a228ed0ec7f4";
    expect(parseNormalizeArgs([])).toEqual({});
    expect(parseNormalizeArgs(["--limit", "50", "--posting", id, "--reclassify"])).toEqual({
      limit: 50,
      postingId: id,
      reclassify: true,
    });
    expect(parseNormalizeArgs(["--limit=5"])).toEqual({ limit: 5 });
    expect(() => parseNormalizeArgs(["--limit", "0"])).toThrow(/positive/);
    expect(() => parseNormalizeArgs(["--limit"])).toThrow(/needs a value/);
    expect(() => parseNormalizeArgs(["--posting", "abc"])).toThrow(/UUID/);
    expect(() => parseNormalizeArgs(["--all"])).toThrow(/Unknown normalize argument/);
  });

  it("refuses to build a client without ANTHROPIC_API_KEY", () => {
    expect(() =>
      buildLlmClient({
        env: { ANTHROPIC_API_KEY: " " } as JobsEnv,
        db: {} as never,
        settings: createFakeSettings(),
      }),
    ).toThrow(
      expect.objectContaining({
        code: "CONFIG_INVALID",
        message: expect.stringContaining("ANTHROPIC_API_KEY"),
      }),
    );
  });

  it("renders up to 50 needs-review questions with a count of the rest", () => {
    const items = Array.from({ length: 50 }, (_, i) => ({
      questionId: `${i}`,
      source: "form" as const,
      text: `Question | ${i}`,
      textHash: `h${i}`,
      guess: "location: US",
    }));
    const md = renderNeedsReview(items, 53);
    expect(md).toContain("#### Questions needing review (53)");
    expect(md).toContain("| form | Question \\| 0 | location: US | `h0` |");
    expect(md).toContain("…and 3 more.");
    expect(renderNeedsReview([], 0)).toBe("");
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("normalize command (TEST_DATABASE_URL)", () => {
  const conn = url ? createNodeDb(url) : undefined;
  afterAll(async () => conn?.close());
  const db = () => (conn as NonNullable<typeof conn>).db;
  const base = (env: Partial<JobsEnv> = {}) => ({
    db: db(),
    blobs: createFakeBlobStore(),
    settings: createFakeSettings(),
    log: silent,
    env: env as JobsEnv,
  });

  it("fails the run with CONFIG_INVALID when ANTHROPIC_API_KEY is missing", async () => {
    const result = await runJob("normalize", makeNormalizeCommand(), base(), [], { summaryFile: undefined });
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("ANTHROPIC_API_KEY is not set"),
    });
  });

  it("refuses --reclassify without the PASSED file, before any work", async () => {
    let ran = false;
    const cmd = makeNormalizeCommand({
      llm: createFakeLlmClient([], { settings: createFakeSettings() }).client,
      hasPassed: () => false,
      normalize: (async () => {
        ran = true;
        return {} as NormalizeStats;
      }) as never,
    });
    const result = await runJob("normalize-reclassify-test", cmd, base(), ["--reclassify"], {
      summaryFile: undefined,
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("Refusing --reclassify") });
    expect(ran).toBe(false);
  });

  it("adds a summary line when the run stopped early", async () => {
    const summaryFile = join(await mkdtemp(join(tmpdir(), "jobs-")), "summary.md");
    const cmd = makeNormalizeCommand({
      llm: createFakeLlmClient([], { settings: createFakeSettings() }).client,
      normalize: (async () =>
        ({
          budgetPaused: true,
          providerStopped: true,
          stopReason: "LLM provider: provider refused the account: invalid x-api-key",
        }) as NormalizeStats) as never,
    });
    const result = await runJob("normalize-stop-test", cmd, base(), [], { summaryFile });
    expect(result).toMatchObject({ ok: true, stats: { providerStopped: true } });
    const md = await readFile(summaryFile, "utf8");
    expect(md).toContain("⚠️ **Normalize stopped early:** LLM provider: provider refused the account");
    expect(md).toContain("`budget_paused`");
  });

  it("normalizes one posting end to end, records the 7.9 stats and lists needs-review questions in the summary", async () => {
    const companyId = newId();
    await db()
      .insert(companies)
      .values({ id: companyId, name: "Jobs Test Co", ats: "greenhouse", boardSlug: `jt-${newShortId()}` });
    const postingId = newId();
    const shortId = newShortId();
    const now = new Date();
    await db()
      .insert(postings)
      .values({
        id: postingId,
        companyId,
        ats: "greenhouse",
        boardSlug: "jt",
        externalJobId: postingId,
        title: "Backend Engineer",
        itTrack: "backend",
        applyUrl: "https://example.com/a",
        jobUrl: "https://example.com/j",
        descriptionText: null,
        contentHash: "h",
        shortId,
        urlSlug: `jt/backend-${shortId}`,
        firstSeenAt: now,
        lastSeenAt: now,
        lastChangedAt: now,
      });
    const questionId = newId();
    const text = `Do you hold an active clearance at level ${shortId}?`;
    await db()
      .insert(questions)
      .values({
        id: questionId,
        textHash: `jobs-test-${shortId}`,
        text,
        source: "form",
        fieldType: "single_select",
        options: [{ label: "Yes" }, { label: "No" }],
        taxonomyVersion: KNOCKOUT_TAXONOMY_VERSION,
      });
    await db().insert(postingQuestions).values({ postingId, questionId, required: true, position: 0 });

    const unsure = JSON.stringify({
      isScreening: true,
      conditions: [{ type: "clearance", level: "active", country: "United States" }],
      confidence: 0.4,
      note: null,
    });
    const settings = createFakeSettings();
    const { client } = createFakeLlmClient([unsure, unsure], { settings });
    const summaryFile = join(await mkdtemp(join(tmpdir(), "jobs-")), "summary.md");
    const kind = `normalize-test-${Date.now()}`;
    const result = await runJob(
      kind,
      makeNormalizeCommand({ llm: client }),
      { ...base(), settings },
      ["--posting", postingId],
      {
        summaryFile,
      },
    );
    expect(result.ok).toBe(true);
    expect(result.stats).toMatchObject({
      postingsSelected: 1,
      postingsDone: 1,
      questionsEscalated: 0, // D44: no Sonnet; the unsure question goes straight to review
      questionsNeedsReview: 1,
      descriptionsNoCandidates: 1,
      budgetPaused: false,
      timeLimitHit: false,
    });
    for (const key of [
      "postingsSelected",
      "postingsDone",
      "postingsSkippedLanguage",
      "postingsFailed",
      "questionsClassified",
      "questionsSkipRule",
      "questionsOverride",
      "questionsEscalated",
      "questionsNeedsReview",
      "questionsFailedAttempts",
      "descriptionsExtracted",
      "descriptionsNoCandidates",
      "requirementsStored",
      "requirementsDroppedPreferred",
      "quoteRejected",
      "mappingFailures",
      "llmCalls",
      "llmCostUsd",
      "budgetPaused",
      "timeLimitHit",
      "durationMs",
      "requirementsEscalated",
      "providerStopped",
      "stopReason",
      "overridesRemoved",
    ])
      expect(result.stats, key).toHaveProperty(key);
    const [row] = await db().select().from(jobRuns).where(eq(jobRuns.kind, kind));
    expect(row).toMatchObject({
      status: "succeeded",
      stats: expect.objectContaining({ questionsNeedsReview: 1 }),
    });
    const md = await readFile(summaryFile, "utf8");
    expect(md).toContain("#### Questions needing review");
    expect(md).toContain(text);
    expect(md).toContain("clearance: active (US)");
    const [p] = await db().select().from(postings).where(eq(postings.id, postingId));
    expect(p).toMatchObject({ language: "en", normalizationStatus: "done" });
  });
});
