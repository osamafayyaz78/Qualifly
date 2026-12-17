import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeDb, eq, jobRuns } from "@qualifly/db";
import { createFakeBlobStore, createFakeSettings, createLogger } from "@qualifly/platform";
import { afterAll, describe, expect, it } from "vitest";
import { healthcheck } from "./commands/healthcheck";
import type { JobsEnv } from "./context";
import { renderSummary, runJob } from "./run-job";

const silent = createLogger({ write: () => {} });
const env = {} as JobsEnv;

describe("renderSummary", () => {
  it("renders a Markdown table of stats and the error", () => {
    const md = renderSummary("crawl", { ok: false, stats: { boards: 3 }, error: "boom" }, 1500);
    expect(md).toContain("❌ `crawl` failed in 1.5 s");
    expect(md).toContain("**Error:** boom");
    expect(md).toContain("| boards | 3 |");
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("runJob + healthcheck (TEST_DATABASE_URL)", () => {
  const conn = url ? createNodeDb(url) : undefined;
  afterAll(async () => conn?.close());
  const db = () => (conn as NonNullable<typeof conn>).db;

  it("records a successful healthcheck and writes the Actions summary", async () => {
    const summaryFile = join(await mkdtemp(join(tmpdir(), "jobs-")), "summary.md");
    const blobs = createFakeBlobStore();
    const result = await runJob(
      "healthcheck",
      healthcheck,
      { db: db(), blobs, settings: createFakeSettings(), log: silent, env },
      [],
      { summaryFile },
    );
    expect(result).toMatchObject({
      ok: true,
      stats: { database: "ok", storage: "ok", llmMonthlyCapUsd: 10 },
    });
    expect(blobs.keys()).toEqual([]); // the test object was cleaned up
    expect(await readFile(summaryFile, "utf8")).toContain("✅ `healthcheck` succeeded");

    const [row] = await db().select().from(jobRuns).where(eq(jobRuns.kind, "healthcheck")).limit(1);
    expect(row?.status).toBe("succeeded");
    expect(row?.finishedAt).toBeInstanceOf(Date);
  });

  it("records a failed run with the error", async () => {
    const result = await runJob(
      "failing-test-job",
      async () => {
        throw new Error("R2 unreachable");
      },
      { db: db(), blobs: createFakeBlobStore(), settings: createFakeSettings(), log: silent, env },
      [],
      { summaryFile: undefined },
    );
    expect(result).toMatchObject({ ok: false, error: "R2 unreachable" });
    const [row] = await db().select().from(jobRuns).where(eq(jobRuns.kind, "failing-test-job")).limit(1);
    expect(row).toMatchObject({ status: "failed", stats: { error: "R2 unreachable" } });
  });
});
