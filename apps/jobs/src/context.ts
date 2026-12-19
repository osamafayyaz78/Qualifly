import type { Db } from "@qualifly/db";
import type { BlobStore, Logger, Settings } from "@qualifly/platform";
import { EnvParts } from "@qualifly/platform";
import { z } from "zod";

/**
 * Environment for jobs run by GitHub Actions. Everything a later wave needs (e.g. ANTHROPIC_API_KEY)
 * is optional here; the command that needs it validates it.
 */
export const JobsEnv = z.object({
  DATABASE_URL: EnvParts.databaseUrl,
  R2_ACCOUNT_ID: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().min(1),
  CRAWLER_CONTACT: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});
export type JobsEnv = z.infer<typeof JobsEnv>;

/** What every command receives. */
export interface JobContext {
  db: Db;
  blobs: BlobStore;
  settings: Settings;
  log: Logger;
  env: JobsEnv;
  /** The job_runs row id for this run. */
  jobRunId: string;
  /** Adds a Markdown section to the Actions summary under the stats table (e.g. failed boards). */
  addSummary: (markdown: string) => void;
}

/** Stats a command returns; stored in job_runs.stats and shown in the Actions summary. */
export type JobStats = Record<string, string | number | boolean | null>;

export type Command = (ctx: JobContext, args: string[]) => Promise<JobStats>;
