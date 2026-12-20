import { ATS } from "@qualifly/core";
import { and, type Db, eq, gte, jobRuns, lt, ne } from "@qualifly/db";
import {
  type BoardOutcome,
  buildUserAgent,
  type CrawlOptions,
  crawlAll,
  createHttpClient,
  MAX_FAILED_BOARD_SHARE,
  tooManyBoardsFailed,
} from "@qualifly/sources";
import type { Command } from "../context";
import { JobFailure } from "../run-job";

export type CrawlArgs = Pick<CrawlOptions, "only" | "recheckQuestions"> & { force?: boolean };

/** `--board <ats>:<slug>`, `--recheck-questions` and `--force` (Spec 01 §5.7, §7.1). */
export function parseCrawlArgs(args: string[]): CrawlArgs {
  const opts: CrawlArgs = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--recheck-questions") {
      opts.recheckQuestions = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--board" || arg.startsWith("--board=")) {
      const value = arg === "--board" ? args[++i] : arg.slice("--board=".length);
      const [ats, ...rest] = (value ?? "").split(":");
      const slug = rest.join(":").trim();
      const parsed = ATS.safeParse(ats?.trim().toLowerCase());
      if (!parsed.success || !slug)
        throw new Error(`--board expects <ats>:<slug>, e.g. greenhouse:pulumicorporation`);
      opts.only = { ats: parsed.data, slug };
    } else {
      throw new Error(`Unknown crawl argument: ${arg}`);
    }
  }
  return opts;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");

/** Failed boards (up to 50) and boards disabled in this run, for the Actions summary (§7.10). */
export function renderCrawlDetails(outcomes: BoardOutcome[]): string {
  const failed = outcomes.filter((o) => o.status === "failed");
  const disabled = outcomes.filter((o) => o.disabledNow);
  const out: string[] = [];
  if (failed.length) {
    out.push(`#### Failed boards (${failed.length})`, "", "| Board | Error |", "|---|---|");
    for (const o of failed.slice(0, 50)) out.push(`| \`${o.ats}:${o.slug}\` | ${cell(o.error ?? "")} |`);
    if (failed.length > 50) out.push("", `…and ${failed.length - 50} more.`);
    out.push("");
  }
  if (disabled.length) {
    out.push(
      `#### Boards disabled in this run (${disabled.length})`,
      "",
      ...disabled.map((o) => `- \`${o.ats}:${o.slug}\` (7 failed runs in a row)`),
      "",
    );
  }
  return out.join("\n");
}

/**
 * Once a day (Spec 01 §7.1, D38): the start of the UTC day of `now`, and the start time of a crawl that already
 * succeeded since then (other than this run), or null. Scheduled runs can be hours late, so a manual run and a late
 * scheduled run must not both read every board on the same day.
 */
export async function crawlSucceededToday(db: Db, jobRunId: string, now: Date): Promise<Date | null> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({ startedAt: jobRuns.startedAt })
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.kind, "crawl"),
        eq(jobRuns.status, "succeeded"),
        gte(jobRuns.startedAt, dayStart),
        lt(jobRuns.startedAt, dayEnd),
        ne(jobRuns.id, jobRunId),
      ),
    )
    .limit(1);
  return row?.startedAt ?? null;
}

/** The crawl command; `crawl`, `fetchImpl` and `now` can be replaced in tests. */
export function makeCrawlCommand(
  overrides: { crawl?: typeof crawlAll; fetchImpl?: typeof fetch; now?: () => Date } = {},
): Command {
  return async (ctx, args) => {
    const { force, ...opts } = parseCrawlArgs(args);
    // A one-board run (debugging, Spec 06) never counts as the day's crawl and is never skipped.
    if (!opts.only && !force) {
      const earlier = await crawlSucceededToday(
        ctx.db,
        ctx.jobRunId,
        (overrides.now ?? (() => new Date()))(),
      );
      if (earlier) {
        const reason = `A crawl already succeeded today (UTC) at ${earlier.toISOString()}; skipped to keep one read per board per day. Use --force to override.`;
        ctx.log.info("crawl skipped: already crawled today", { earlier: earlier.toISOString() });
        ctx.addSummary(`#### Skipped\n\n${reason}\n`);
        return { skipped: true, reason };
      }
    }
    const http = createHttpClient({
      userAgent: buildUserAgent(ctx.env.CRAWLER_CONTACT),
      ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
    });
    const { stats, outcomes } = await (overrides.crawl ?? crawlAll)(
      { db: ctx.db, blobs: ctx.blobs, settings: ctx.settings, log: ctx.log, http },
      opts,
    );
    const details = renderCrawlDetails(outcomes);
    if (details) ctx.addSummary(details);
    const jobStats = { ...stats };
    if (tooManyBoardsFailed(stats)) {
      const attempted = stats.boardsOk + stats.boardsFailed;
      throw new JobFailure(
        `${stats.boardsFailed} of ${attempted} boards failed (more than ${MAX_FAILED_BOARD_SHARE * 100} %)`,
        jobStats,
      );
    }
    return jobStats;
  };
}

/** Daily crawl of every enabled board (Spec 01 §7.1–7.2). */
export const crawl: Command = makeCrawlCommand();
