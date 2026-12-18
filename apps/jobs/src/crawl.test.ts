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
    const result = await runJob(kind, makeCrawlCommand({ crawl: fakeCrawl, fetchImpl }), base(), [], {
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
    const result = await runJob(kind, makeCrawlCommand({ crawl: fakeCrawl }), base(), [], {
      summaryFile: undefined,
    });
    expect(result).toMatchObject({ ok: true, stats: stats(4, 1) });
    expect((await rowOf(kind))?.status).toBe("succeeded");
  });
});
