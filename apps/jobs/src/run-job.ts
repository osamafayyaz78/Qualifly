import { appendFile } from "node:fs/promises";
import { newId } from "@qualifly/core";
import { eq, jobRuns } from "@qualifly/db";
import type { Command, JobContext, JobStats } from "./context";

export interface RunResult {
  ok: boolean;
  stats: JobStats;
  error?: string;
}

/**
 * Runs one command as a recorded job (Spec 00 §5.9): inserts a job_runs row at start, updates it at the
 * end with status and stats, and appends a Markdown summary to $GITHUB_STEP_SUMMARY in Actions.
 */
export async function runJob(
  kind: string,
  command: Command,
  base: Omit<JobContext, "jobRunId">,
  args: string[] = [],
  opts: { summaryFile?: string | undefined } = {},
): Promise<RunResult> {
  const jobRunId = newId();
  const startedAt = new Date();
  const log = base.log.child({ job: kind, jobRunId });
  await base.db.insert(jobRuns).values({ id: jobRunId, kind, startedAt, status: "running" });
  log.info("job started");

  let result: RunResult;
  try {
    const stats = await command({ ...base, log, jobRunId }, args);
    result = { ok: true, stats };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error("job failed", { err });
    result = { ok: false, stats: {}, error: message };
  }

  const finishedAt = new Date();
  try {
    await base.db
      .update(jobRuns)
      .set({
        finishedAt,
        status: result.ok ? "succeeded" : "failed",
        stats: result.error ? { ...result.stats, error: result.error } : result.stats,
      })
      .where(eq(jobRuns.id, jobRunId));
  } catch (err) {
    log.error("could not record job result", { err });
  }

  const summaryFile = opts.summaryFile ?? process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile)
    await appendFile(summaryFile, renderSummary(kind, result, finishedAt.getTime() - startedAt.getTime()));
  log.info("job finished", {
    ok: result.ok,
    ms: finishedAt.getTime() - startedAt.getTime(),
    ...result.stats,
  });
  return result;
}

export function renderSummary(kind: string, result: RunResult, ms: number): string {
  const rows = Object.entries(result.stats).map(([k, v]) => `| ${k} | ${v ?? "—"} |`);
  return [
    `### ${result.ok ? "✅" : "❌"} \`${kind}\` ${result.ok ? "succeeded" : "failed"} in ${(ms / 1000).toFixed(1)} s`,
    "",
    ...(result.error ? [`**Error:** ${result.error}`, ""] : []),
    ...(rows.length ? ["| Stat | Value |", "|---|---|", ...rows, ""] : []),
    "",
  ].join("\n");
}
