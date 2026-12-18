/**
 * Crawl entry points (Spec 01 §5.6, §7.1, §7.2, §7.10).
 * crawlBoard: fetch one board, snapshot it to R2, fetch Greenhouse questions, sync it. Never throws for a board
 * problem; only for a database error. crawlAll: every enabled board of every enabled ATS, 6 at a time.
 */
import { AppError, type ATS } from "@qualifly/core";
import { and, asc, companies, type Db, eq, sql } from "@qualifly/db";
import type { BlobStore, Logger, Settings } from "@qualifly/platform";
import { CONNECTORS } from "./connectors";
import { BoardFetchError, type HttpClient } from "./http";
import {
  type HashedQuestion,
  hashQuestions,
  jobsNeedingQuestions,
  loadBoardPostings,
  recordBoardFailure,
  syncBoard,
  truncate,
} from "./sync";
import type { BoardResult, Company } from "./types";

export interface CrawlDeps {
  db: Db;
  blobs: BlobStore;
  settings: Settings;
  log: Logger;
  http: HttpClient;
  /** Tests inject a fake clock. */
  now?: () => Date;
}

export interface CrawlOptions {
  /** One board (manual runs, Spec 06). Crawled even if the board is disabled; skipped if its ATS is. */
  only?: { ats: ATS; slug: string };
  /** Default: true on Mondays (UTC). */
  recheckQuestions?: boolean;
  /** Default 6. Host limits from the HTTP client still apply. */
  boardConcurrency?: number;
}

export interface BoardCounts {
  jobsSeen: number;
  nonIt: number;
  invalid: number;
  opened: number;
  edited: number;
  closed: number;
  reopened: number;
  questionsFetched: number;
  questionFailures: number;
  snapshotsWritten: number;
  snapshotFailures: number;
}

export interface BoardOutcome {
  companyId: string;
  ats: ATS;
  slug: string;
  status: "ok" | "failed" | "skipped";
  error?: string;
  disabledNow?: boolean;
  counts: BoardCounts;
}

/** job_runs.stats of a crawl (§7.10). */
export type CrawlStats = {
  boardsTotal: number;
  boardsOk: number;
  boardsFailed: number;
  boardsSkipped: number;
  boardsDisabledNow: number;
  jobsSeen: number;
  nonIt: number;
  invalidJobs: number;
  opened: number;
  edited: number;
  closed: number;
  reopened: number;
  questionsFetched: number;
  questionFailures: number;
  snapshotsWritten: number;
  snapshotFailures: number;
  durationMs: number;
};

/** A run fails when more than this share of attempted (not skipped) boards failed (§5.7). */
export const MAX_FAILED_BOARD_SHARE = 0.2;

export function tooManyBoardsFailed(stats: Pick<CrawlStats, "boardsOk" | "boardsFailed">): boolean {
  const attempted = stats.boardsOk + stats.boardsFailed;
  return attempted > 0 && stats.boardsFailed / attempted > MAX_FAILED_BOARD_SHARE;
}

const emptyCounts = (): BoardCounts => ({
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
});

const isMonday = (d: Date) => d.getUTCDay() === 1;

/** Short message for companies.last_error and logs: kind, status, first 200 characters. */
export function describeError(err: unknown): string {
  if (err instanceof BoardFetchError)
    return truncate(`${err.kind}${err.status ? ` ${err.status}` : ""}: ${err.message}`);
  return truncate(`error: ${err instanceof Error ? err.message : String(err)}`);
}

/** R2 key: raw/{ats}/{board_slug}/{YYYY-MM-DD}/{kind}.json.gz (Spec 00 §6.4, Q12). */
export function snapshotKey(company: Pick<Company, "ats" | "boardSlug">, now: Date, kind: string): string {
  return `raw/${company.ats}/${company.boardSlug}/${now.toISOString().slice(0, 10)}/${kind}.json.gz`;
}

export async function crawlBoard(
  deps: CrawlDeps,
  company: Company,
  opts: { recheckQuestions?: boolean } = {},
): Promise<BoardOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const log = deps.log.child({ ats: company.ats, board: company.boardSlug });
  const counts = emptyCounts();
  const base = { companyId: company.id, ats: company.ats, slug: company.boardSlug, counts };
  const connector = CONNECTORS[company.ats];

  const fail = async (message: string): Promise<BoardOutcome> => {
    const { disabledNow, consecutiveFailures } = await recordBoardFailure(deps.db, company.id, message, now);
    log.warn("board failed", { error: message, consecutiveFailures, disabledNow });
    return { ...base, status: "failed", error: message, disabledNow };
  };

  const snapshot = async (kind: string, body: string) => {
    const key = snapshotKey(company, now, kind);
    try {
      await deps.blobs.put(key, body, { gzip: true, contentType: "application/json" });
      counts.snapshotsWritten++;
    } catch (err) {
      counts.snapshotFailures++;
      log.warn("snapshot write failed", { key, error: describeError(err) });
    }
  };

  let result: BoardResult;
  try {
    result = await connector.fetchBoard(company.boardSlug, deps.http);
  } catch (err) {
    return fail(describeError(err));
  }
  counts.jobsSeen = result.jobs.length;
  counts.invalid = result.invalidJobs;
  await snapshot("jobs", result.rawBody);

  const total = result.jobs.length + result.invalidJobs;
  if (total > 0 && result.invalidJobs * 2 > total) {
    return fail(`invalid: ${result.invalidJobs} of ${total} jobs had a missing field or URL`);
  }

  const fetched = new Map<string, HashedQuestion[]>();
  const fetchQuestions = connector.fetchQuestions;
  if (fetchQuestions) {
    const recheck = opts.recheckQuestions ?? isMonday(now);
    const ids = await jobsNeedingQuestions(result.jobs, await loadBoardPostings(deps.db, company), recheck);
    const raws: [string, string][] = [];
    await Promise.all(
      ids.map(async (id) => {
        try {
          const res = await fetchQuestions(company.boardSlug, id, deps.http);
          fetched.set(id, await hashQuestions(res.questions));
          raws.push([id, res.rawBody]);
          counts.questionsFetched++;
        } catch (err) {
          // Keep the stored question set; never fails the board (§7.5).
          counts.questionFailures++;
          log.warn("question fetch failed", { job: id, error: describeError(err) });
        }
      }),
    );
    if (raws.length) {
      raws.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      await snapshot("questions", `{${raws.map(([id, body]) => `${JSON.stringify(id)}:${body}`).join(",")}}`);
    }
  }

  const sync = await syncBoard(deps.db, { company, jobs: result.jobs, questions: fetched, now });
  counts.nonIt = sync.nonIt;
  counts.opened = sync.opened;
  counts.edited = sync.edited;
  counts.closed = sync.closed;
  counts.reopened = sync.reopened;
  counts.invalid += sync.insertFailures;
  log.info("board crawled", { ...counts });
  return { ...base, status: "ok" };
}

export function summarizeOutcomes(outcomes: BoardOutcome[], durationMs: number): CrawlStats {
  const sum = (k: keyof BoardCounts) => outcomes.reduce((n, o) => n + o.counts[k], 0);
  const count = (s: BoardOutcome["status"]) => outcomes.filter((o) => o.status === s).length;
  return {
    boardsTotal: outcomes.length,
    boardsOk: count("ok"),
    boardsFailed: count("failed"),
    boardsSkipped: count("skipped"),
    boardsDisabledNow: outcomes.filter((o) => o.disabledNow).length,
    jobsSeen: sum("jobsSeen"),
    nonIt: sum("nonIt"),
    invalidJobs: sum("invalid"),
    opened: sum("opened"),
    edited: sum("edited"),
    closed: sum("closed"),
    reopened: sum("reopened"),
    questionsFetched: sum("questionsFetched"),
    questionFailures: sum("questionFailures"),
    snapshotsWritten: sum("snapshotsWritten"),
    snapshotFailures: sum("snapshotFailures"),
    durationMs,
  };
}

export async function crawlAll(
  deps: CrawlDeps,
  opts: CrawlOptions = {},
): Promise<{ stats: CrawlStats; outcomes: BoardOutcome[] }> {
  const started = Date.now();
  const now = deps.now ?? (() => new Date());
  const recheckQuestions = opts.recheckQuestions ?? isMonday(now());
  const log = deps.log.child({ step: "crawl" });

  let list: Company[];
  if (opts.only) {
    list = await deps.db
      .select()
      .from(companies)
      .where(
        and(
          eq(companies.ats, opts.only.ats),
          sql`lower(${companies.boardSlug}) = ${opts.only.slug.toLowerCase()}`,
        ),
      );
    if (list.length === 0)
      throw new AppError(
        "NOT_FOUND",
        `No company for ${opts.only.ats}:${opts.only.slug}; add it to the seed`,
        404,
      );
  } else {
    list = await deps.db
      .select()
      .from(companies)
      .where(eq(companies.enabled, true))
      .orderBy(asc(companies.ats), asc(companies.boardSlug));
  }

  const atsEnabled = new Map<ATS, boolean>();
  for (const ats of new Set(list.map((c) => c.ats)))
    atsEnabled.set(ats, await deps.settings.get(`sources.${ats}.enabled`));

  const outcomes: BoardOutcome[] = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      const c = list[i] as Company;
      if (!atsEnabled.get(c.ats)) {
        outcomes[i] = {
          companyId: c.id,
          ats: c.ats,
          slug: c.boardSlug,
          status: "skipped",
          counts: emptyCounts(),
        };
        continue;
      }
      try {
        outcomes[i] = await crawlBoard(deps, c, { recheckQuestions });
      } catch (err) {
        // A database error for one board must not stop the others; the 20 % rule decides the run.
        // Drizzle wraps driver errors ("Failed query: insert into ..."); the cause has the real reason.
        const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : null;
        const error = truncate(`database: ${cause ?? (err instanceof Error ? err.message : String(err))}`);
        log.error("board crawl crashed", { ats: c.ats, board: c.boardSlug, error });
        outcomes[i] = {
          companyId: c.id,
          ats: c.ats,
          slug: c.boardSlug,
          status: "failed",
          error,
          counts: emptyCounts(),
        };
      }
    }
  };
  const concurrency = Math.max(1, opts.boardConcurrency ?? 6);
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));

  const stats = summarizeOutcomes(outcomes, Date.now() - started);
  log.info("crawl finished", stats);
  return { stats, outcomes };
}
