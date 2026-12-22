/**
 * normalizeAll, classifyQuestion, extractDescription and loadPostingConditions against a real Postgres
 * (TEST_DATABASE_URL), with a scripted LLM behind the real budget guard. This file uses its own throwaway database.
 */
import { newId } from "@qualifly/core";
import {
  and,
  type Db,
  eq,
  jobRuns,
  llmUsage,
  postingQuestions,
  postings,
  questions,
  sql,
} from "@qualifly/db";
import { createDbUsageStore, createFakeSettings } from "@qualifly/platform";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listNeedsReview, normalizeAll } from "../src/normalize";
import { loadPostingConditions } from "../src/posting-conditions";
import { PROMPT_VERSION as DESCRIPTION_VERSION } from "../src/prompts/description";
import { PROMPT_VERSION as QUESTION_VERSION } from "../src/prompts/question";
import type { NormalizeDeps } from "../src/types";
import {
  addCompany,
  addFormQuestion,
  addPosting,
  createTempDatabase,
  englishDescription,
  link,
  qResult,
  type Responder,
  SPONSORSHIP,
  scriptedLlm,
  silentLog,
  testDbUrl,
  US_LOCATION,
} from "./helpers";

const AUTH = "You must be authorized to work in the United States.";
const NO_SPONSOR = "We are unable to sponsor visas for this role.";
const YEARS = "5+ years of backend experience required.";
const GERMAN = [
  "Wir suchen eine erfahrene Softwareentwicklerin oder einen erfahrenen Softwareentwickler für unser Team in Berlin.",
  "Du arbeitest eng mit Produkt und Design zusammen und verantwortest neue Funktionen von der Idee bis zum Betrieb.",
  "Wir bieten flexible Arbeitszeiten, ein Weiterbildungsbudget und ein modernes Büro mitten in der Stadt.",
  "Voraussetzung sind mehrere Jahre Erfahrung mit TypeScript sowie sehr gute Deutschkenntnisse in Wort und Schrift.",
].join(" ");

const wa = { type: "work_authorization", countries: ["United States"], mode: "any" };
const req = (quote: string, conditions: object[], confidence = 0.9) => ({
  quote,
  strength: "required",
  conditions,
  confidence,
});

/** Answers by content: known sentences get their conditions, unknown questions a confident "no conditions". */
const standard: Responder = (c) => {
  if (c.kind === "question") {
    if (c.prompt.includes("sponsorship")) return qResult([SPONSORSHIP], 0.95);
    if (c.prompt.includes("reside")) return qResult([US_LOCATION], c.tier === "small" ? 0.5 : 0.9);
    return qResult([], 0.9, true);
  }
  const reqs = [];
  if (c.prompt.includes(AUTH)) reqs.push(req(AUTH, [wa]));
  if (c.prompt.includes(NO_SPONSOR))
    reqs.push(req(NO_SPONSOR, [{ type: "sponsorship", sponsorshipAvailable: false }]));
  if (c.prompt.includes(YEARS))
    reqs.push(req(YEARS, [{ type: "min_experience", years: 5, skill: "backend" }]));
  return { requirements: reqs };
};

describe.skipIf(!testDbUrl)("normalizeAll (TEST_DATABASE_URL)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let company: string;
  beforeAll(async () => {
    temp = await createTempDatabase();
    db = temp.db;
    company = await addCompany(db);
  });
  afterAll(async () => temp?.drop());
  // Each test sees only its own postings: everything older is finished.
  beforeEach(async () => {
    await db.update(postings).set({ normalizationStatus: "done", language: "en" });
  });

  async function newJobRun(): Promise<string> {
    const id = newId();
    await db.insert(jobRuns).values({ id, kind: "normalize", startedAt: new Date(), status: "running" });
    return id;
  }

  function deps(
    respond: Responder,
    opts: Partial<NormalizeDeps> & {
      settings?: ReturnType<typeof createFakeSettings>;
      delayMs?: number;
    } = {},
  ) {
    const settings = opts.settings ?? createFakeSettings({ "llm.escalate": true }); // covers the Sonnet path
    const llm = scriptedLlm(respond, {
      settings,
      usage: createDbUsageStore(db),
      ...(opts.delayMs ? { delayMs: opts.delayMs } : {}),
    });
    const d: NormalizeDeps = { db, llm: llm.client, settings, log: silentLog, overrides: [], ...opts };
    return { deps: d, ...llm };
  }

  const posting = async (id: string) => (await db.select().from(postings).where(eq(postings.id, id)))[0];
  const question = async (id: string) => (await db.select().from(questions).where(eq(questions.id, id)))[0];

  it("runs the whole pipeline: language, ordering, shared questions, skip list, escalation, descriptions, stats", async () => {
    const a = await addPosting(db, company, { description: englishDescription(AUTH, YEARS), remote: true });
    const b = await addPosting(db, company, {
      description: englishDescription(NO_SPONSOR, AUTH),
      remote: false,
      firstSeenAt: new Date("2026-12-19T00:00:00Z"),
    });
    const de = await addPosting(db, company, { description: GERMAN });
    const sponsor = await addFormQuestion(
      db,
      "Do you now or will you in the future require visa sponsorship?",
    );
    const linkedin = await addFormQuestion(db, "LinkedIn Profile", { fieldType: "text", options: null });
    const reside = await addFormQuestion(db, "Where do you currently reside?", {
      options: ["Alabama", "Alaska", "I am not located in the United States"],
    });
    const germanOnly = await addFormQuestion(db, "Sprechen Sie Deutsch?");
    await link(db, a, sponsor, 0);
    await link(db, a, linkedin, 1, false);
    await link(db, b, sponsor, 0);
    await link(db, b, reside, 1);
    await link(db, de, germanOnly, 0);

    const jobRunId = await newJobRun();
    const { deps: d, calls } = deps(standard, { jobRunId });
    const stats = await normalizeAll(d);

    // Non-English: skipped, no LLM call with its text, and its only question untouched.
    expect(await posting(de)).toMatchObject({ language: "other", normalizationStatus: "skipped" });
    expect(calls.some((c) => c.prompt.includes("Deutsch") || c.prompt.includes("Berlin"))).toBe(false);
    expect(await question(germanOnly)).toMatchObject({ status: "pending", attempts: 0 });

    expect(await posting(a)).toMatchObject({ language: "en", normalizationStatus: "done" });
    expect(await posting(b)).toMatchObject({ normalizationStatus: "done" });

    // The shared question was classified once.
    expect(calls.filter((c) => c.kind === "question" && c.prompt.includes("sponsorship"))).toHaveLength(1);
    expect(await question(sponsor)).toMatchObject({
      status: "classified",
      method: "llm_small",
      knockoutType: "sponsorship",
      model: "claude-haiku-5-5",
      promptVersion: QUESTION_VERSION,
      attempts: 0,
      lastError: null,
    });
    expect((await question(sponsor))?.classifiedAt).toBeInstanceOf(Date);
    expect(await question(linkedin)).toMatchObject({
      status: "classified",
      method: "skip_rule",
      conditions: [],
      confidence: 1,
    });
    expect(await question(reside)).toMatchObject({
      status: "classified",
      method: "llm_large",
      knockoutType: "location",
    });

    // Description rows: exact quote, hash, de-duplicated across postings (AUTH is in both).
    const descRows = await db.select().from(questions).where(eq(questions.source, "description"));
    expect(descRows.map((r) => r.text).sort()).toEqual([AUTH, YEARS, NO_SPONSOR].sort());
    const auth = descRows.find((r) => r.text === AUTH);
    expect(auth).toMatchObject({
      fieldType: null,
      options: null,
      status: "classified",
      method: "llm_small",
      promptVersion: DESCRIPTION_VERSION,
    });
    const authLinks = await db
      .select()
      .from(postingQuestions)
      .where(eq(postingQuestions.questionId, auth?.id as string));
    expect(authLinks.map((l) => l.postingId).sort()).toEqual([a, b].sort());
    expect(authLinks.every((l) => l.required)).toBe(true);

    expect(stats).toMatchObject({
      postingsSelected: 2,
      postingsDone: 2,
      postingsSkippedLanguage: 1,
      postingsFailed: 0,
      questionsClassified: 2,
      questionsSkipRule: 1,
      questionsOverride: 0,
      questionsEscalated: 1,
      questionsNeedsReview: 0,
      questionsFailedAttempts: 0,
      descriptionsExtracted: 2,
      descriptionsNoCandidates: 0,
      requirementsStored: 4,
      requirementsDroppedPreferred: 0,
      requirementsEscalated: 0,
      providerStopped: false,
      stopReason: null,
      overridesRemoved: 0,
      quoteRejected: 0,
      mappingFailures: 0,
      budgetPaused: false,
      timeLimitHit: false,
    });
    const [usage] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(llmUsage)
      .where(eq(llmUsage.jobRunId, jobRunId));
    expect(stats.llmCalls).toBe(usage?.n);
    expect(stats.llmCalls).toBe(calls.length);
    expect(stats.llmCostUsd).toBeGreaterThan(0);
    expect(typeof stats.durationMs).toBe("number");
    const cached = await db.select().from(llmUsage).where(eq(llmUsage.jobRunId, jobRunId));
    expect(cached.every((u) => u.cacheReadTokens === 900)).toBe(true);

    // Precedence (§7.7, D37): B's form only asks about sponsorship (null), so the description's "we do not sponsor"
    // is stricter and is NOT superseded.
    const pc = (await loadPostingConditions(db, [a, b, de])).get(b);
    expect(pc).toMatchObject({ postingId: b, status: "done", language: "en" });
    const items = pc?.items ?? [];
    expect(items.map((i) => [i.source, i.condition?.type ?? null, i.superseded])).toEqual([
      ["form", "sponsorship", false],
      ["form", "location", false],
      ["description", "work_authorization", false],
      ["description", "sponsorship", false],
    ]);
    expect(items[3]).toMatchObject({ required: true, sourceText: NO_SPONSOR, questionStatus: "classified" });
    const pa = (await loadPostingConditions(db, [a])).get(a);
    expect(pa?.items.find((i) => i.questionId === linkedin)).toMatchObject({
      condition: null,
      required: false,
    });
    expect((await loadPostingConditions(db, [de])).get(de)?.items).toEqual([
      expect.objectContaining({ questionStatus: "pending", condition: null }),
    ]);
  });

  it("orders remote postings first, then newest, and honours --limit", async () => {
    const onsiteNew = await addPosting(db, company, {
      description: null,
      remote: false,
      firstSeenAt: new Date("2026-12-19"),
    });
    const unknownOld = await addPosting(db, company, {
      description: null,
      remote: null,
      firstSeenAt: new Date("2026-12-01"),
    });
    const remoteOld = await addPosting(db, company, {
      description: null,
      remote: true,
      firstSeenAt: new Date("2026-11-01"),
    });
    const { deps: d } = deps(standard);
    expect(await normalizeAll(d, { limit: 1 })).toMatchObject({ postingsSelected: 1, postingsDone: 1 });
    expect((await posting(remoteOld))?.normalizationStatus).toBe("done");
    expect((await posting(unknownOld))?.normalizationStatus).toBe("pending");
    await normalizeAll(d, { limit: 1 });
    expect((await posting(unknownOld))?.normalizationStatus).toBe("done");
    expect((await posting(onsiteNew))?.normalizationStatus).toBe("pending");
  });

  it("retries failed questions on later runs and reviews them after the third; failed extractions fail the posting", async () => {
    const p = await addPosting(db, company, { description: englishDescription(YEARS) });
    const q = await addFormQuestion(db, "Do you have a valid driver's licence?");
    await link(db, p, q, 0);
    const { deps: d } = deps(() => new Error("Anthropic is overloaded"));

    const r1 = await normalizeAll(d);
    expect(r1).toMatchObject({ questionsFailedAttempts: 1, postingsDone: 0, postingsFailed: 0 });
    expect(await question(q)).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: expect.stringContaining("overloaded"),
    });
    expect(await posting(p)).toMatchObject({ normalizationStatus: "pending", normalizationAttempts: 1 });

    await normalizeAll(d);
    expect(await question(q)).toMatchObject({ status: "pending", attempts: 2 });

    const r3 = await normalizeAll(d);
    expect(await question(q)).toMatchObject({
      status: "needs_review",
      attempts: 3,
      method: "failed_attempts",
    });
    expect(await posting(p)).toMatchObject({ normalizationStatus: "failed", normalizationAttempts: 3 });
    expect(r3).toMatchObject({ questionsNeedsReview: 1, postingsFailed: 1 });
    expect((await listNeedsReview({ db })).map((i) => i.questionId)).toContain(q);

    // A failed posting is not selected again.
    expect(await normalizeAll(d)).toMatchObject({ postingsSelected: 0 });
  });

  it("finishes a posting once its questions are reviewed and its description extracted", async () => {
    const p = await addPosting(db, company, { description: englishDescription(AUTH) });
    const q = await addFormQuestion(db, "Are you willing to relocate to Austin?");
    await link(db, p, q, 0);
    const { deps: d } = deps((c) =>
      c.kind === "question"
        ? qResult([{ type: "onsite", mode: "relocate", locations: ["Austin"] }], 0.3)
        : standard(c, 0),
    );
    await normalizeAll(d);
    expect(await question(q)).toMatchObject({ status: "needs_review", method: "llm_large", confidence: 0.3 });
    expect((await posting(p))?.normalizationStatus).toBe("done");
    const review = await listNeedsReview({ db }, 50);
    expect(review.find((i) => i.questionId === q)).toMatchObject({
      guess: "onsite: relocate (Austin)",
      source: "form",
    });
  });

  it("re-applies merged overrides to questions not decided by an override, and fails early on an invalid file", async () => {
    const q = await addFormQuestion(db, "Are you at least 18 years of age?", {
      textHash: "override-hash-18",
    });
    await db
      .update(questions)
      .set({ status: "classified", method: "llm_small", conditions: [] })
      .where(eq(questions.id, q));
    const override = {
      textHash: "override-hash-18",
      source: "form" as const,
      text: "Are you at least 18 years of age?",
      isScreening: true,
      conditions: [
        {
          type: "other_required" as const,
          questionText: "x",
          requiredAnswer: "yes" as const,
          source: "form" as const,
          sourceText: "x",
          confidence: 1,
        },
      ],
      note: "Age check",
      decidedAt: "2026-12-19",
    };
    const { deps: d, calls } = deps(standard, { overrides: [override] });
    expect(await normalizeAll(d)).toMatchObject({ questionsOverride: 1 });
    expect(await question(q)).toMatchObject({
      method: "override",
      status: "classified",
      knockoutType: "other_required",
      confidence: 1,
    });
    expect((await question(q))?.conditions?.[0]).toMatchObject({
      sourceText: "Are you at least 18 years of age?",
    });
    expect(await normalizeAll(d)).toMatchObject({ questionsOverride: 0 }); // already applied

    const p = await addPosting(db, company, { description: englishDescription(AUTH) });
    const bad = deps(standard, { overrides: [{ ...override, decidedAt: "yesterday" }] });
    await expect(normalizeAll(bad.deps)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(bad.calls).toHaveLength(0);
    expect((await posting(p))?.normalizationStatus).toBe("pending");
    expect(calls.length).toBeGreaterThanOrEqual(0);
  });

  it("stops cleanly when the budget runs out, marks the rest budget_paused, and continues next run", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(await addPosting(db, company, { description: englishDescription(AUTH) }));
    const settings = createFakeSettings({ "llm.concurrency": 1 });
    const { deps: d, calls } = deps(
      (c, i) => {
        if (i === 1) settings.set("llm.paused", true); // the guard refuses every later call
        return standard(c, i);
      },
      { settings },
    );
    const r1 = await normalizeAll(d);
    expect(r1).toMatchObject({ budgetPaused: true, postingsDone: 2 });
    expect(calls).toHaveLength(2);
    const statuses = await Promise.all(ids.map(async (id) => (await posting(id))?.normalizationStatus));
    expect(statuses.filter((s) => s === "done")).toHaveLength(2);
    expect(statuses.filter((s) => s === "budget_paused")).toHaveLength(3);

    settings.set("llm.paused", false);
    const r2 = await normalizeAll(d);
    expect(r2).toMatchObject({ budgetPaused: false, postingsSelected: 3, postingsDone: 3 });
  });

  it("stops starting postings after normalize.max_minutes, leaving the rest as they were", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(await addPosting(db, company, { description: englishDescription(YEARS) }));
    let t = Date.parse("2026-12-19T02:00:00Z");
    const settings = createFakeSettings({ "llm.concurrency": 1, "normalize.max_minutes": 45 });
    const { deps: d } = deps(
      (c, i) => {
        t += 20 * 60_000; // every call "takes" 20 minutes
        return standard(c, i);
      },
      { settings, now: () => new Date(t) },
    );
    const r = await normalizeAll(d);
    expect(r).toMatchObject({ timeLimitHit: true, postingsDone: 3, budgetPaused: false });
    const statuses = await Promise.all(ids.map(async (id) => (await posting(id))?.normalizationStatus));
    expect(statuses.filter((s) => s === "pending")).toHaveLength(2);
    expect(r.durationMs).toBe(60 * 60_000);
  });

  it("keeps at most llm.concurrency calls in flight", async () => {
    for (let i = 0; i < 10; i++) {
      const p = await addPosting(db, company, { description: null });
      await link(db, p, await addFormQuestion(db, `Unique question number ${i}?`), 0);
    }
    const settings = createFakeSettings({ "llm.concurrency": 3 });
    const { deps: d, maxActive } = deps(standard, { settings, delayMs: 10 });
    expect(await normalizeAll(d)).toMatchObject({ postingsDone: 10, questionsClassified: 10 });
    expect(maxActive()).toBeLessThanOrEqual(3);
    expect(maxActive()).toBeGreaterThan(1);
  });

  it("--reclassify resets questions classified with an older prompt and their postings", async () => {
    // Earlier tests left failed_attempts questions, which --reclassify also resets; keep this test to its own rows.
    await db.update(questions).set({ method: "skip_rule" }).where(eq(questions.method, "failed_attempts"));
    const p = await addPosting(db, company, { description: null, status: "done", language: "en" });
    const old = await addFormQuestion(db, "Do you require sponsorship to work in the US?");
    const current = await addFormQuestion(db, "Another sponsorship question?");
    const skip = await addFormQuestion(db, "GitHub", { fieldType: "text", options: null });
    await db
      .update(questions)
      .set({
        status: "classified",
        method: "llm_small",
        promptVersion: "question-2026-01-01.1",
        conditions: [],
      })
      .where(eq(questions.id, old));
    await db
      .update(questions)
      .set({ status: "classified", method: "llm_small", promptVersion: QUESTION_VERSION, conditions: [] })
      .where(eq(questions.id, current));
    await db
      .update(questions)
      .set({ status: "classified", method: "skip_rule", conditions: [] })
      .where(eq(questions.id, skip));
    for (const [i, q] of [old, current, skip].entries()) await link(db, p, q as string, i);

    const { deps: d, calls } = deps(standard);
    expect(await normalizeAll(d)).toMatchObject({ postingsSelected: 0 }); // nothing to do without --reclassify
    const r = await normalizeAll(d, { reclassify: true });
    expect(r).toMatchObject({
      questionsReset: 1,
      postingsSelected: 1,
      postingsDone: 1,
      questionsClassified: 1,
    });
    expect(calls).toHaveLength(1);
    expect(await question(old)).toMatchObject({
      promptVersion: QUESTION_VERSION,
      knockoutType: "sponsorship",
    });
  });

  it("--posting processes one English posting and rejects unknown ids", async () => {
    const p = await addPosting(db, company, { description: englishDescription(AUTH) });
    const other = await addPosting(db, company, { description: englishDescription(AUTH) });
    const { deps: d } = deps(standard);
    expect(await normalizeAll(d, { postingId: p })).toMatchObject({ postingsSelected: 1, postingsDone: 1 });
    expect((await posting(other))?.normalizationStatus).toBe("pending");
    await expect(normalizeAll(d, { postingId: newId() })).rejects.toMatchObject({
      code: "POSTING_NOT_FOUND",
    });
  });

  it("re-extraction replaces a posting's description links but keeps its form links", async () => {
    const p = await addPosting(db, company, { description: englishDescription(AUTH, YEARS) });
    const q = await addFormQuestion(db, "Do you now require visa sponsorship?");
    await link(db, p, q, 0);
    const { deps: d } = deps(standard);
    await normalizeAll(d);
    await db
      .update(postings)
      .set({ descriptionText: englishDescription(YEARS), normalizationStatus: "pending" })
      .where(eq(postings.id, p));
    await normalizeAll(d);
    const links = await db
      .select({ text: questions.text, source: questions.source })
      .from(postingQuestions)
      .innerJoin(questions, eq(questions.id, postingQuestions.questionId))
      .where(and(eq(postingQuestions.postingId, p)));
    expect(links.map((l) => `${l.source}:${l.text}`).sort()).toEqual(
      [`description:${YEARS}`, "form:Do you now require visa sponsorship?"].sort(),
    );
  });

  it("keeps separate rows for one partial quote in two different sentences (D35)", async () => {
    const EU = "This role is remote within the EU or UK.";
    const US = "This role is remote within the US only.";
    const pe = await addPosting(db, company, { description: englishDescription(EU) });
    const pu = await addPosting(db, company, { description: englishDescription(US) });
    const place = (regions: string[], countries: string[]) => ({
      type: "location",
      allowed: { countries, regions, subdivisions: [] },
      excludedCountries: [],
    });
    const { deps: d } = deps((c) =>
      c.kind === "question"
        ? qResult([], 0.9, true)
        : {
            requirements: [
              req("This role is remote", [
                c.prompt.includes("EU") ? place(["EU", "UK"], []) : place([], ["US"]),
              ]),
            ],
          },
    );
    expect(await normalizeAll(d)).toMatchObject({ requirementsStored: 2, postingsDone: 2 });
    const all = await loadPostingConditions(db, [pe, pu]);
    const eu = all.get(pe)?.items.filter((i) => i.source === "description") ?? [];
    const us = all.get(pu)?.items.filter((i) => i.source === "description") ?? [];
    expect(eu).toEqual([expect.objectContaining({ sourceText: EU })]);
    expect(us).toEqual([expect.objectContaining({ sourceText: US })]);
    expect(eu[0]?.condition).toMatchObject({ allowedRegions: ["EU", "UK"], allowedCountries: [] });
    expect(us[0]?.condition).toMatchObject({ allowedCountries: ["US"], allowedRegions: [] });
    expect(eu[0]?.questionId).not.toBe(us[0]?.questionId);
  });

  it("stops the run after 5 transport failures in a row, without charging the stop to an item", async () => {
    await db.update(questions).set({ method: "skip_rule" }).where(eq(questions.method, "failed_attempts"));
    const ids: string[] = [];
    for (let i = 0; i < 7; i++)
      ids.push(await addPosting(db, company, { description: englishDescription(YEARS) }));
    const settings = createFakeSettings({ "llm.concurrency": 1 });
    const { deps: d, calls } = deps(() => Object.assign(new Error("503 overloaded"), { status: 503 }), {
      settings,
    });
    const r = await normalizeAll(d);
    expect(calls).toHaveLength(5);
    expect(r).toMatchObject({ providerStopped: true, budgetPaused: true, postingsDone: 0 });
    expect(r.stopReason).toMatch(/5 provider failures in a row/);
    const rows = await Promise.all(ids.map(posting));
    expect(rows.filter((p) => p?.normalizationAttempts === 1)).toHaveLength(4);
    expect(rows.filter((p) => p?.normalizationStatus === "budget_paused")).toHaveLength(3);
    expect(rows.filter((p) => p?.normalizationAttempts === 0)).toHaveLength(3);
  });

  it.each([
    ["an authentication error (401)", Object.assign(new Error("invalid x-api-key"), { status: 401 })],
    [
      "an exhausted credit balance (400)",
      Object.assign(new Error("Your credit balance is too low to access the Anthropic API"), { status: 400 }),
    ],
  ])("stops the run at once on %s, with no attempts counted", async (_name, error) => {
    const q = await addFormQuestion(db, `A question that needs the model ${Math.random()}?`);
    const p = await addPosting(db, company, { description: englishDescription(YEARS) });
    const p2 = await addPosting(db, company, { description: englishDescription(YEARS) });
    await link(db, p, q, 0);
    const settings = createFakeSettings({ "llm.concurrency": 1 });
    const { deps: d, calls } = deps(() => error, { settings });
    const r = await normalizeAll(d);
    expect(calls).toHaveLength(1);
    expect(r).toMatchObject({ providerStopped: true, budgetPaused: true, questionsFailedAttempts: 0 });
    expect(r.stopReason).toMatch(/provider refused the account/);
    expect(await question(q)).toMatchObject({ status: "pending", attempts: 0 });
    expect(await posting(p)).toMatchObject({
      normalizationStatus: "budget_paused",
      normalizationAttempts: 0,
    });
    expect(await posting(p2)).toMatchObject({
      normalizationStatus: "budget_paused",
      normalizationAttempts: 0,
    });
  });

  it("--reclassify resets failed_attempts questions and failed postings", async () => {
    const p = await addPosting(db, company, { description: englishDescription(YEARS) });
    const q = await addFormQuestion(db, "Do you need a visa sponsorship letter?");
    await link(db, p, q, 0);
    await db
      .update(questions)
      .set({ status: "needs_review", method: "failed_attempts", attempts: 3 })
      .where(eq(questions.id, q));
    await db
      .update(postings)
      .set({ normalizationStatus: "failed", normalizationAttempts: 3 })
      .where(eq(postings.id, p));
    const { deps: d } = deps(standard);
    expect(await normalizeAll(d)).toMatchObject({ postingsSelected: 0 });
    const r = await normalizeAll(d, { reclassify: true });
    expect(r.questionsReset).toBeGreaterThanOrEqual(1);
    expect(await question(q)).toMatchObject({ status: "classified", method: "llm_small", attempts: 0 });
    expect(await posting(p)).toMatchObject({ normalizationStatus: "done", normalizationAttempts: 0 });
  });

  it("re-applies an edited override and resets rows whose override was removed", async () => {
    const q = await addFormQuestion(db, "Are you 21 or older?", { textHash: "override-hash-21" });
    const p = await addPosting(db, company, { description: null });
    await link(db, p, q, 0);
    const entry = (requiredAnswer: "yes" | "no") => ({
      textHash: "override-hash-21",
      source: "form" as const,
      text: "Are you 21 or older?",
      isScreening: true,
      conditions: [
        {
          type: "other_required" as const,
          questionText: "x",
          requiredAnswer,
          source: "form" as const,
          sourceText: "x",
          confidence: 1,
        },
      ],
      note: "Age",
      decidedAt: "2026-12-20",
    });
    await normalizeAll(deps(standard, { overrides: [entry("yes")] }).deps);
    expect((await question(q))?.conditions?.[0]).toMatchObject({ requiredAnswer: "yes" });
    expect((await posting(p))?.normalizationStatus).toBe("done");

    // Edited entry: applied again.
    const edited = await normalizeAll(deps(standard, { overrides: [entry("no")] }).deps);
    expect(edited.questionsOverride).toBe(1);
    expect((await question(q))?.conditions?.[0]).toMatchObject({ requiredAnswer: "no" });
    // Unchanged entry: nothing to do.
    expect((await normalizeAll(deps(standard, { overrides: [entry("no")] }).deps)).questionsOverride).toBe(0);

    // Removed entry: back to pending, its posting re-queued, then classified by the model.
    const { deps: d, calls } = deps(standard, { overrides: [] });
    const removed = await normalizeAll(d);
    expect(removed.overridesRemoved).toBe(1);
    expect(calls.some((c) => c.prompt.includes("Are you 21 or older?"))).toBe(true);
    expect(await question(q)).toMatchObject({ method: "llm_small", status: "classified" });
    expect((await posting(p))?.normalizationStatus).toBe("done");
  });

  it("re-detects the language of a posting Spec 01 re-queued after it was skipped", async () => {
    const p = await addPosting(db, company, { description: GERMAN });
    const { deps: d } = deps(standard);
    await normalizeAll(d);
    expect(await posting(p)).toMatchObject({ language: "other", normalizationStatus: "skipped" });
    // Spec 01 sees an edit (now English) and re-queues it.
    await db
      .update(postings)
      .set({ descriptionText: englishDescription(AUTH), normalizationStatus: "pending" })
      .where(eq(postings.id, p));
    expect(await normalizeAll(d)).toMatchObject({ postingsSelected: 1, postingsDone: 1 });
    expect(await posting(p)).toMatchObject({ language: "en", normalizationStatus: "done" });
  });

  it("starts the failed-extraction count again after Spec 01 changes the posting", async () => {
    const p = await addPosting(db, company, { description: englishDescription(YEARS) });
    const { deps: failing } = deps(() => new Error("bad gateway"));
    await normalizeAll(failing);
    await normalizeAll(failing);
    expect(await posting(p)).toMatchObject({ normalizationAttempts: 2, normalizationStatus: "pending" });
    // Spec 01 edits the posting: last_changed_at moves past the last counted failure.
    await db
      .update(postings)
      .set({ lastChangedAt: new Date(Date.now() + 60_000) })
      .where(eq(postings.id, p));
    await normalizeAll(failing);
    expect(await posting(p)).toMatchObject({ normalizationAttempts: 1, normalizationStatus: "pending" });
  });
});
