import { and, desc, eq, isNotNull, jobRuns, sql } from "@qualifly/db";
import { Hono } from "hono";
import type { AppEnv } from "../app";

export interface HealthBody {
  status: "ok" | "degraded";
  db: "ok" | "error";
  storage: "ok" | "error";
  version: string;
  /** Latest successfully finished crawl (running or crashed runs are ignored); null until Spec 01 runs. Spec 05 warns when it is over 48 hours old. */
  lastCrawlAt: string | null;
}

export const healthRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const { db, pingStorage, version } = c.get("deps");
  const log = c.get("log");

  let dbStatus: HealthBody["db"] = "ok";
  let lastCrawlAt: string | null = null;
  try {
    await db.execute(sql`select 1`);
    const [row] = await db
      .select({ finishedAt: jobRuns.finishedAt })
      .from(jobRuns)
      .where(
        and(
          eq(jobRuns.kind, "crawl"),
          eq(jobRuns.status, "succeeded"),
          isNotNull(jobRuns.finishedAt),
          // A crawl skipped by the once-a-day guard (Spec 01 §7.1) read nothing.
          sql`coalesce(${jobRuns.stats}->>'skipped', 'false') <> 'true'`,
        ),
      )
      .orderBy(desc(jobRuns.finishedAt))
      .limit(1);
    lastCrawlAt = row?.finishedAt ? row.finishedAt.toISOString() : null;
  } catch (err) {
    dbStatus = "error";
    log.warn("health: database check failed", { err });
  }

  let storage: HealthBody["storage"] = "ok";
  try {
    await pingStorage();
  } catch (err) {
    storage = "error";
    log.warn("health: storage check failed", { err });
  }

  const status: HealthBody["status"] = dbStatus === "ok" && storage === "ok" ? "ok" : "degraded";
  const body: HealthBody = { status, db: dbStatus, storage, version, lastCrawlAt };
  return c.json(body, status === "ok" ? 200 : 503);
});
