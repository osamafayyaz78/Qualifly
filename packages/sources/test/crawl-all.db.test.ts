/** crawlAll against its own throwaway database: board selection, ATS switches, stats and the 20 % rule. */
import { type ATS, isAppError, newId } from "@qualifly/core";
import { companies, type Db, eq } from "@qualifly/db";
import { createFakeBlobStore, createFakeSettings } from "@qualifly/platform";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CrawlDeps, crawlAll, tooManyBoardsFailed } from "../src/crawl";
import {
  createTempDatabase,
  fixture,
  type Route,
  routedFetch,
  silentLog,
  testDbUrl,
  testHttp,
} from "./helpers";

const GH = "boards-api.greenhouse.io/v1/boards";

describe("tooManyBoardsFailed", () => {
  it("is true only above 20 % of attempted boards", () => {
    expect(tooManyBoardsFailed({ boardsOk: 4, boardsFailed: 1 })).toBe(false); // exactly 20 %
    expect(tooManyBoardsFailed({ boardsOk: 3, boardsFailed: 1 })).toBe(true); // 25 %
    expect(tooManyBoardsFailed({ boardsOk: 0, boardsFailed: 0 })).toBe(false);
  });
});

describe.skipIf(!testDbUrl)("crawlAll (TEST_DATABASE_URL)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  beforeAll(async () => {
    temp = await createTempDatabase();
    db = temp.db;
    const add = (ats: ATS, slug: string, name: string, enabled = true) =>
      db.insert(companies).values({ id: newId(), ats, boardSlug: slug, name, enabled });
    await add("greenhouse", "pulumicorporation", "Pulumi");
    await add("greenhouse", "beamup", "BeamUp");
    await add("lever", "arvor-insurance", "Arvor");
    await add("ashby", "alterion", "Alterion");
    await add("workable", "awesomemotive", "Awesome Motive");
    await add("greenhouse", "disabled-board", "Disabled", false);
  });
  afterAll(async () => temp?.drop());

  let ashbyRoute: Route = { status: 503 };
  const routes = {
    [`${GH}/pulumicorporation/jobs`]: fixture("greenhouse-board-pulumicorporation.json"),
    [`${GH}/pulumicorporation/jobs/7984527003`]: fixture("greenhouse-job-7984527003-questions.json"),
    [`${GH}/pulumicorporation/jobs/7677578003`]: fixture("greenhouse-job-8037733003-questions.json"),
    [`${GH}/beamup/jobs`]: fixture("greenhouse-board-beamup.json"),
    "api.lever.co/v0/postings/arvor-insurance": fixture("lever-board-arvor-insurance.json"),
    "api.ashbyhq.com/posting-api/job-board/alterion": () => ashbyRoute,
    "apply.workable.com/api/v1/widget/accounts/awesomemotive": fixture("workable-board-awesomemotive.json"),
  };
  const make = (now: Date, settings = createFakeSettings({ "sources.workable.enabled": false })) => {
    const fetchImpl = routedFetch(routes);
    const deps: CrawlDeps = {
      db,
      blobs: createFakeBlobStore(),
      settings,
      log: silentLog,
      http: testHttp(fetchImpl),
      now: () => now,
    };
    return { deps, calls: fetchImpl.calls };
  };

  it("crawls enabled boards of enabled ATS and returns the §7.10 stats", async () => {
    const { deps, calls } = make(new Date("2026-12-16T01:17:00Z")); // Wednesday
    const { stats, outcomes } = await crawlAll(deps);
    expect(stats).toEqual({
      boardsTotal: 5,
      boardsOk: 3,
      boardsFailed: 1,
      boardsSkipped: 1,
      boardsDisabledNow: 0,
      jobsSeen: 10,
      nonIt: 8,
      invalidJobs: 0,
      opened: 2,
      edited: 0,
      closed: 0,
      reopened: 0,
      questionsFetched: 2,
      questionFailures: 0,
      snapshotsWritten: 4,
      snapshotFailures: 0,
      durationMs: expect.any(Number),
    });
    expect(tooManyBoardsFailed(stats)).toBe(true); // 1 of 4 attempted = 25 %
    expect(outcomes.find((o) => o.slug === "alterion")).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^http 503/),
    });
    expect(outcomes.find((o) => o.slug === "awesomemotive")?.status).toBe("skipped");
    expect(outcomes.some((o) => o.slug === "disabled-board")).toBe(false);
    expect(calls.some((u) => u.includes("workable"))).toBe(false);
    expect(calls.some((u) => u.includes("disabled-board"))).toBe(false);
  });

  it("rechecks every open Greenhouse posting's questions on Mondays, and passes the 20 % rule when all succeed", async () => {
    ashbyRoute = fixture("ashby-board-alterion.json");
    const { deps } = make(new Date("2026-12-21T01:17:00Z")); // Monday
    const { stats } = await crawlAll(deps);
    expect(stats).toMatchObject({ boardsOk: 4, boardsFailed: 0, opened: 3, questionsFetched: 2 });
    expect(tooManyBoardsFailed(stats)).toBe(false);
    const { stats: tuesday } = await crawlAll(make(new Date("2026-12-22T01:17:00Z")).deps);
    expect(tuesday.questionsFetched).toBe(0);
  });

  it("crawls a single board with `only` (case-insensitive, even if disabled), and rejects unknown boards", async () => {
    const { deps, calls } = make(new Date("2026-12-23T01:17:00Z"));
    const { stats } = await crawlAll(deps, { only: { ats: "greenhouse", slug: "PulumiCorporation" } });
    expect(stats).toMatchObject({ boardsTotal: 1, boardsOk: 1 });
    expect(calls.every((u) => u.includes("pulumicorporation"))).toBe(true);

    const disabled = await crawlAll(make(new Date("2026-12-23T01:17:00Z")).deps, {
      only: { ats: "greenhouse", slug: "disabled-board" },
    });
    expect(disabled.stats).toMatchObject({ boardsTotal: 1, boardsFailed: 1 }); // 404 from the fake API

    const err = await crawlAll(deps, { only: { ats: "lever", slug: "nope" } }).catch((e) => e);
    expect(isAppError(err) && err.code).toBe("NOT_FOUND");
  });

  it("skips every board of an ATS switched off in settings", async () => {
    const settings = createFakeSettings({
      "sources.greenhouse.enabled": false,
      "sources.workable.enabled": false,
    });
    const { stats } = await crawlAll(make(new Date("2026-12-24T01:17:00Z"), settings).deps);
    expect(stats).toMatchObject({ boardsTotal: 5, boardsSkipped: 3, boardsOk: 2 });
    const [pulumi] = await db.select().from(companies).where(eq(companies.boardSlug, "pulumicorporation"));
    expect(pulumi?.lastFetchedAt).toEqual(new Date("2026-12-23T01:17:00Z")); // untouched by this run
  });
});
