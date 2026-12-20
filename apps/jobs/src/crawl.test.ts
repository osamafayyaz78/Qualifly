import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeDb, eq, jobRuns } from "@qualifly/db";
import { createFakeBlobStore, createFakeSettings, createLogger } from "@qualifly/platform";
import type { BoardOutcome, CrawlStats, crawlAll } from "@qualifly/sources";
import { afterAll, describe, expect, it } from "vitest";
import { commands } from "./commands";
import { makeCrawlCommand, parseCrawlArgs, renderCrawlDetails } from "./commands/crawl";
import type { JobsEnv } from "./context";
import { JobFailure, renderSummary, runJob } from "./run-job";

const silent = createLogger({ write: () => {} });
const env = { CRAWLER_CONTACT: "ops@example.com" } as JobsEnv;

const outcome = (
  slug: string,
  status: BoardOutcome["status"],
  extra: Partial<BoardOutcome> = {},
): BoardOutcome => ({
  companyId: slug,
  ats: "greenhouse",
  slug,
  status,
  counts: {
    jobsSeen: 0,
    nonIt: 0,
    invalid: 0,
    opened: 0,
    edited: 0,
    closed: 0,
    reopened: 0,
    questionsFetched: 0,
    questionFailures: 0,
    snapshotsWritten: 0,
    snapshotFailures: 0,
  },
  ...extra,
});

const stats = (ok: number, failed: number): CrawlStats => ({
  boardsTotal: ok + failed,
  boardsOk: ok,
  boardsFailed: failed,
  boardsSkipped: 0,
  boardsDisabledNow: 1,
  jobsSeen: 10,
  nonIt: 4,
  invalidJobs: 0,
  opened: 6,
  edited: 0,
  closed: 0,
  reopened: 0,
  questionsFetched: 6,
  questionFailures: 0,
  snapshotsWritten: 9,
  snapshotFailures: 0,
  durationMs: 1234,
});

describe("commands", () => {
  it("registers seed, crawl and retention", () => {
    expect(Object.keys(commands)).toEqual(
      expect.arrayContaining(["healthcheck", "seed", "crawl", "retention"]),
    );
  });
});

describe("parseCrawlArgs", () => {
  it("reads --force", () => {
    expect(parseCrawlArgs(["--force"])).toEqual({ force: true });
  });

  it("reads --board and --recheck-questions", () => {
    expect(parseCrawlArgs([])).toEqual({});
    expect(parseCrawlArgs(["--board", "greenhouse:pulumicorporation", "--recheck-questions"])).toEqual({
      only: { ats: "greenhouse", slug: "pulumicorporation" },
      recheckQuestions: true,
    });
    expect(parseCrawlArgs(["--board=Lever:metabase"])).toEqual({ only: { ats: "lever", slug: "metabase" } });
  });

  it("rejects bad arguments", () => {
    expect(() => parseCrawlArgs(["--board", "smartrecruiters:x"])).toThrow(/<ats>:<slug>/);
    expect(() => parseCrawlArgs(["--board", "greenhouse:"])).toThrow(/<ats>:<slug>/);
    expect(() => parseCrawlArgs(["--board"])).toThrow(/<ats>:<slug>/);
    expect(() => parseCrawlArgs(["--fast"])).toThrow(/Unknown crawl argument/);
  });
});

describe("renderCrawlDetails and renderSummary", () => {
  it("lists up to 50 failed boards and the boards disabled in this run", () => {
    const outcomes = [
      ...Array.from({ length: 52 }, (_, i) => outcome(`b${i}`, "failed", { error: `http 404: gone | ${i}` })),
      outcome("dead", "failed", { error: "http 500: oops", disabledNow: true }),
      outcome("fine", "ok"),
    ];
    const md = renderCrawlDetails(outcomes);
    expect(md).toContain("#### Failed boards (53)");
    expect(md).toContain("| `greenhouse:b0` | http 404: gone \\| 0 |");
    expect(md).not.toContain("greenhouse:b50`");
    expect(md).toContain("…and 3 more.");
    expect(md).toContain("#### Boards disabled in this run (1)\n\n- `greenhouse:dead`");
    expect(renderCrawlDetails([outcome("fine", "ok")])).toBe("");
  });

  it("renders added sections under the stats table", () => {
    const md = renderSummary(
      "crawl",
      { ok: true, stats: { boardsOk: 1 }, sections: ["#### Failed boards (0)"] },
      10,
    );
    expect(md.indexOf("| boardsOk | 1 |")).toBeLessThan(md.indexOf("#### Failed boards (0)"));
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("crawl command and JobFailure (TEST_DATABASE_URL)", () => {
  const conn = url ? createNodeDb(url) : undefined;
  afterAll(async () => conn?.close());
  const base = () => ({
    db: (conn as NonNullable<typeof conn>).db,
    blobs: createFakeBlobStore(),
    settings: createFakeSettings(),
    log: silent,
    env,
  });
  const rowOf = async (kind: string) =>
    (await (conn as NonNullable<typeof conn>).db.select().from(jobRuns).where(eq(jobRuns.kind, kind)))[0];

  it("a JobFailure fails the run but stores its stats and renders its summary", async () => {
    const kind = `jobfailure-test-${Date.now()}`;
    const summaryFile = join(await mkdtemp(join(tmpdir(), "jobs-")), "summary.md");
    const result = await runJob(
      kind,
      async (ctx) => {
        ctx.addSummary("#### Extra section");
        throw new JobFailure("too many failures", { boardsOk: 3, boardsFailed: 1 });
      },
      base(),
      [],
      { summaryFile },
    );
    expect(result).toMatchObject({
      ok: false,
      error: "too many failures",
      stats: { boardsOk: 3, boardsFailed: 1 },
    });
    expect(await rowOf(kind)).toMatchObject({
      status: "failed",
      stats: { boardsOk: 3, boardsFailed: 1, error: "too many failures" },
    });
    const md = await readFile(summaryFile, "utf8");
    expect(md).toContain(`❌ \`${kind}\` failed`);
    expect(md).toContain("| boardsFailed | 1 |");
    expect(md).toContain("#### Extra section");
  });

  it("crawl fails the run when more than 20 % of attempted boards failed, with the stats stored", async () => {
    let seenUserAgent = "";
    const fakeCrawl = (async (deps) => {
      await deps.http.getText("https://boards-api.greenhouse.io/v1/boards/x/jobs");
      return {
        stats: stats(3, 1),
        outcomes: [outcome("a", "ok"), outcome("b", "failed", { error: "http 500: x", disabledNow: true })],
      };
    }) as typeof crawlAll;
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      seenUserAgent = (init?.headers as Record<string, string> | undefined)?.["User-Agent"] ?? "";
      return new Response("{}");
    }) as unknown as typeof fetch;
    const kind = `crawl-test-${Date.now()}`;
    const summaryFile = join(await mkdtemp(join(tmpdir(), "jobs-")), "summary.md");
    // A fixed day with no other crawl rows, so the once-a-day guard (D38) never skips this run.
    const now = () => new Date("2031-03-05T09:20:00Z");
    const result = await runJob(kind, makeCrawlCommand({ crawl: fakeCrawl, fetchImpl, now }), base(), [], {
      summaryFile,
    });
    expect(seenUserAgent).toBe("QualiflyBot/1.0 (+https://app.qualifly.workers.dev; ops@example.com)");
    expect(result.ok).toBe(false);
    expect(result.error).toBe("1 of 4 boards failed (more than 20 %)");
    const row = await rowOf(kind);
    expect(row?.status).toBe("failed");
    expect(row?.stats).toMatchObject({ ...stats(3, 1), error: "1 of 4 boards failed (more than 20 %)" });
    const md = await readFile(summaryFile, "utf8");
    expect(md).toContain("| `greenhouse:b` | http 500: x |");
    expect(md).toContain("#### Boards disabled in this run (1)");
  });

  it("crawl succeeds at 20 % failed boards or fewer", async () => {
    const fakeCrawl = (async () => ({ stats: stats(4, 1), outcomes: [] })) as unknown as typeof crawlAll;
    const kind = `crawl-ok-test-${Date.now()}`;
    const now = () => new Date("2031-03-06T09:20:00Z"); // see above
    const result = await runJob(kind, makeCrawlCommand({ crawl: fakeCrawl, now }), base(), [], {
      summaryFile: undefined,
    });
    expect(result).toMatchObject({ ok: true, stats: stats(4, 1) });
    expect((await rowOf(kind))?.status).toBe("succeeded");
  });

  describe("once a day (Spec 01 §7.1, D38)", () => {
    // A fixed day far from any other test's rows, so tests sharing the database can't interfere.
    const day = "2031-03-04";
    const at = (time: string) => new Date(`${day}T${time}Z`);
    const db = () => (conn as NonNullable<typeof conn>).db;
    let calls = 0;
    const fakeCrawl = (async () => {
      calls++;
      return { stats: stats(4, 0), outcomes: [] };
    }) as unknown as typeof crawlAll;
    const earlierCrawl = async (startedAt: Date, extra: Partial<typeof jobRuns.$inferInsert> = {}) => {
      const id = crypto.randomUUID();
      await db()
        .insert(jobRuns)
        .values({
          id,
          kind: "crawl",
          status: "succeeded",
          startedAt,
          finishedAt: startedAt,
          stats: {},
          ...extra,
        });
      return id;
    };
    const run = (args: string[], now: Date) =>
      runJob("crawl", makeCrawlCommand({ crawl: fakeCrawl, now: () => now }), base(), args, {
        summaryFile: undefined,
      });

    it("skips when a crawl already succeeded earlier the same UTC day, and records why", async () => {
      const id = await earlierCrawl(at("02:00:00"));
      try {
        calls = 0;
        const result = await run([], at("09:20:00"));
        expect(calls).toBe(0);
        expect(result.ok).toBe(true);
        expect(result.stats).toMatchObject({ skipped: true });
        expect(String(result.stats?.reason)).toContain(`${day}T02:00:00.000Z`);
      } finally {
        await db().delete(jobRuns).where(eq(jobRuns.id, id));
      }
    });

    it("runs with --force, and for a single board, even after today's crawl", async () => {
      const id = await earlierCrawl(at("02:00:00"));
      try {
        calls = 0;
        expect((await run(["--force"], at("09:20:00"))).stats).not.toHaveProperty("skipped");
        expect(
          (await run(["--board", "greenhouse:pulumicorporation"], at("09:20:00"))).stats,
        ).not.toHaveProperty("skipped");
        expect(calls).toBe(2);
      } finally {
        await db().delete(jobRuns).where(eq(jobRuns.id, id));
      }
    });

    it("runs when the last crawl was the previous UTC day or failed", async () => {
      const yesterday = await earlierCrawl(new Date(`2031-03-03T23:59:00Z`));
      const failed = await earlierCrawl(at("03:00:00"), { status: "failed" });
      try {
        calls = 0;
        await run([], at("00:30:00"));
        expect(calls).toBe(1);
      } finally {
        await db().delete(jobRuns).where(eq(jobRuns.id, yesterday));
        await db().delete(jobRuns).where(eq(jobRuns.id, failed));
      }
    });
  });
});
