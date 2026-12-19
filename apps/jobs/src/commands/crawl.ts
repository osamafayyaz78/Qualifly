import { ATS } from "@qualifly/core";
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

/** `--board <ats>:<slug>` and `--recheck-questions` (Spec 01 §5.7). */
export function parseCrawlArgs(args: string[]): Pick<CrawlOptions, "only" | "recheckQuestions"> {
  const opts: Pick<CrawlOptions, "only" | "recheckQuestions"> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--recheck-questions") {
      opts.recheckQuestions = true;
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

/** The crawl command; `crawl` and `fetchImpl` can be replaced in tests. */
export function makeCrawlCommand(
  overrides: { crawl?: typeof crawlAll; fetchImpl?: typeof fetch } = {},
): Command {
  return async (ctx, args) => {
    const opts = parseCrawlArgs(args);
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
