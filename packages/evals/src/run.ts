/**
 * The eval runner (Spec 02 §8.3):
 *
 *   pnpm --filter @qualifly/evals eval --recorded   # replays recorded/<version>/*.json: no network, no secret
 *   pnpm --filter @qualifly/evals eval --live       # real models through LlmClient; refreshes recordings
 *
 * Options: --data <dir> (default data/), --recorded-dir <dir> (default recorded/), --report <file> (default
 * report.md), --threshold <0..1> (default: the llm.confidence_threshold default, 0.55 since D41).
 *
 * Exit codes:
 *   0  finished: the gate passed, or the result is provisional (not every row reviewed), or there is no gold data
 *      yet (nothing to evaluate), or no recordings exist yet for the current prompt versions (LLM parts skipped)
 *   1  the gate failed on a fully reviewed set, a gold file is malformed, a recording is missing, or a live call
 *      could not be made (budget, provider)
 *   2  usage or configuration error (unknown argument, --live without ANTHROPIC_API_KEY)
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Condition } from "@qualifly/core";
import {
  DESCRIPTION_PROMPT_VERSION,
  decideContext,
  decideDescription,
  decideQuestion,
  QUESTION_PROMPT_VERSION,
  type QuestionRow,
} from "@qualifly/knockouts";
import { type LlmClient, SETTING_DEFAULTS } from "@qualifly/platform";
import { type Calibration, calibrate } from "./calibrate";
import {
  allSets,
  type GoldDescription,
  type GoldQuestion,
  type GoldSetName,
  loadGoldSets,
  MIN_SIZES,
} from "./data";
import {
  fillClient,
  itemHash,
  MissingRecordingError,
  mergeCalls,
  passedFilePath,
  type RecordedCall,
  readRecording,
  recordingClient,
  recordingPath,
  replayClient,
  writeRecording,
} from "./recording";
import { renderReport } from "./report";
import {
  type DescriptionPrediction,
  type EvalScores,
  evaluateGate,
  type GateResult,
  languageAccuracy,
  prefilterRecall,
  type QuestionPrediction,
  scoreDescriptions,
  scoreQuestions,
  skipListConflicts,
  titleScores,
  typeSet,
} from "./score";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export const DEFAULT_DATA_DIR = here("../data/");
export const DEFAULT_RECORDED = here("../recorded/");
export const DEFAULT_REPORT = here("../report.md");

export interface LiveClient {
  client: LlmClient;
  /** Spend so far, when the usage store can tell. */
  costUsd?: () => Promise<number>;
  close?: () => Promise<void>;
}

export interface RunOptions {
  mode: "recorded" | "live";
  /** Live only: re-record every call instead of filling in just the new or changed ones. */
  full?: boolean;
  dataDir: string;
  recordedDir: string;
  /** null: do not write report.md. */
  reportPath: string | null;
  threshold: number;
  /** D44: escalate to the large model below the threshold (default: the llm.escalate default, off). */
  escalate?: boolean;
  /** Required for live mode. */
  liveClient?: () => Promise<LiveClient>;
  concurrency?: number;
  log?: (line: string) => void;
  now?: () => Date;
  /** Spec sizes by default (§8.1); tests use small synthetic sets. */
  minSizes?: Record<GoldSetName, number>;
}

export interface RunResult {
  exitCode: 0 | 1 | 2;
  message: string;
  report: string | null;
  gate: GateResult | null;
  scores: EvalScores | null;
  calibration: Calibration | null;
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
      for (let it = queue.shift(); it !== undefined; it = queue.shift()) await fn(it);
    }),
  );
}

function questionRow(g: GoldQuestion & { id: string }): QuestionRow {
  return {
    id: g.id,
    textHash: g.textHash ?? "",
    text: g.text,
    source: "form",
    fieldType: g.fieldType,
    options: g.options?.map((label) => ({ label })) ?? null,
    status: "pending",
    method: null,
    attempts: 0,
    required: g.required ?? null,
  };
}

const questionInput = (g: GoldQuestion) => [g.text, g.fieldType, g.options, g.required ?? null];

export async function runEval(opts: RunOptions): Promise<RunResult> {
  const log = opts.log ?? (() => {});
  const result = (exitCode: 0 | 1 | 2, message: string, rest: Partial<RunResult> = {}): RunResult => ({
    exitCode,
    message,
    report: null,
    gate: null,
    scores: null,
    calibration: null,
    ...rest,
  });

  const gold = loadGoldSets(opts.dataDir);
  const sets = allSets(gold);
  const malformed = sets.flatMap(([, s]) => s.errors.map((e) => `${s.file} ${e}`));
  if (malformed.length) return result(1, `Gold data is malformed:\n  ${malformed.slice(0, 20).join("\n  ")}`);
  if (sets.every(([, s]) => s.rows.length === 0)) {
    const state = sets.map(([, s]) => `${s.file}: ${s.exists ? "empty" : "missing"}`).join(", ");
    return result(0, `No gold data to evaluate in ${opts.dataDir} (${state}). Nothing was scored.`);
  }

  const notices: string[] = [];
  const provisionalReasons: string[] = [];
  for (const [name, s] of sets) {
    const unreviewed = s.rows.filter((r) => !r.reviewed).length;
    if (!s.exists || s.rows.length === 0)
      provisionalReasons.push(`${s.file} is ${s.exists ? "empty" : "missing"}`);
    else if (s.rows.length < (opts.minSizes ?? MIN_SIZES)[name as GoldSetName])
      provisionalReasons.push(
        `${s.file} has ${s.rows.length} rows (spec: at least ${(opts.minSizes ?? MIN_SIZES)[name as GoldSetName]})`,
      );
    if (unreviewed > 0)
      provisionalReasons.push(`${unreviewed} of ${s.rows.length} rows in ${s.file} are not reviewed yet`);
  }

  // LLM parts.
  let live: LiveClient | null = null;
  if (opts.mode === "live") {
    if (!opts.liveClient) return result(2, "--live needs a live LLM client (ANTHROPIC_API_KEY)");
    live = await opts.liveClient();
  }
  const missing: string[] = [];
  /** Paid model calls in this run (fill mode replays the rest). */
  const liveCalls = { live: 0 };
  const questionPreds: QuestionPrediction[] = [];
  const descriptionPreds: DescriptionPrediction[] = [];
  let scoredQuestions = false;
  let scoredDescriptions = false;

  const canReplay = (version: string, what: string, count: number) => {
    if (count === 0) return false;
    if (opts.mode === "live") return true;
    if (existsSync(join(opts.recordedDir, version))) return true;
    notices.push(
      `No recordings for prompt version ${version} yet: ${what} were not scored. Run the live eval (evals.yml or --live) to record them.`,
    );
    return false;
  };

  const clientFor = async (kind: "question" | "description", version: string, id: string, input: unknown) => {
    const hash = await itemHash(kind, input);
    const path = recordingPath(opts.recordedDir, version, hash);
    if (live) {
      const calls: RecordedCall[] = [];
      const existing = opts.full ? null : readRecording(path);
      return {
        client: opts.full
          ? recordingClient(live.client, calls)
          : fillClient(existing, live.client, calls, liveCalls),
        save: () =>
          writeRecording(path, {
            promptVersion: version,
            kind,
            itemId: id,
            calls: opts.full ? calls : mergeCalls(existing, calls),
          }),
      };
    }
    return { client: replayClient(readRecording(path), `${kind} ${id} (${hash})`), save: () => {} };
  };

  try {
    if (canReplay(QUESTION_PROMPT_VERSION, "form questions", gold.questions.rows.length)) {
      scoredQuestions = true;
      await pool(gold.questions.rows, opts.concurrency ?? 4, async (g) => {
        const { client, save } = await clientFor("question", QUESTION_PROMPT_VERSION, g.id, questionInput(g));
        try {
          const d = await decideQuestion(
            decideContext(
              { llm: client },
              opts.threshold,
              [],
              opts.escalate ?? SETTING_DEFAULTS["llm.escalate"],
            ),
            questionRow(g),
          );
          questionPreds.push({
            id: g.id,
            gold: g,
            conditions: d.error ? null : (d.conditions as Condition[] | null),
            confidence: d.confidence,
            status: d.status,
            method: d.method,
            error: d.error,
            firstPass: d.firstPass,
          });
        } catch (err) {
          if (err instanceof MissingRecordingError) missing.push(err.message);
          else throw err;
        } finally {
          save();
        }
      });
    }
    if (canReplay(DESCRIPTION_PROMPT_VERSION, "descriptions", gold.descriptions.rows.length)) {
      scoredDescriptions = true;
      await pool(
        gold.descriptions.rows,
        opts.concurrency ?? 4,
        async (g: GoldDescription & { id: string }) => {
          const { client, save } = await clientFor(
            "description",
            DESCRIPTION_PROMPT_VERSION,
            g.id,
            g.descriptionText,
          );
          try {
            const d = await decideDescription(
              {
                llm: client,
                threshold: opts.threshold,
                escalate: opts.escalate ?? SETTING_DEFAULTS["llm.escalate"],
              },
              g.descriptionText,
            );
            descriptionPreds.push({
              id: g.id,
              gold: g,
              predictedTypes:
                d.kind === "failed" ? null : typeSet(d.requirements.flatMap((r) => r.conditions ?? [])),
            });
          } catch (err) {
            if (err instanceof MissingRecordingError) missing.push(err.message);
            else throw err;
          } finally {
            save();
          }
        },
      );
    }
  } catch (err) {
    await live?.close?.();
    return result(1, `Eval stopped: ${err instanceof Error ? err.message : String(err)}`);
  }

  const byId = <T extends { id: string }>(xs: T[]) =>
    xs.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  const scores: EvalScores = {
    questions: scoredQuestions && missing.length === 0 ? scoreQuestions(byId(questionPreds)) : null,
    descriptions:
      scoredDescriptions && missing.length === 0 ? scoreDescriptions(byId(descriptionPreds)) : null,
    prefilter: gold.descriptions.rows.length ? prefilterRecall(gold.descriptions.rows) : null,
    language: gold.language.rows.length ? languageAccuracy(gold.language.rows) : null,
    titles: gold.titles.rows.length ? titleScores(gold.titles.rows) : null,
    skipConflicts: skipListConflicts(gold.questions.rows),
  };
  const humanQ = questionPreds.filter((p) => p.gold.reviewedBy === "human");
  const humanD = descriptionPreds.filter((p) => p.gold.reviewedBy === "human");
  if (scores.questions || scores.descriptions)
    scores.humanOnly = {
      questions: scores.questions && humanQ.length ? scoreQuestions(byId(humanQ)) : null,
      descriptions: scores.descriptions && humanD.length ? scoreDescriptions(byId(humanD)) : null,
    };
  // Calibrated on Haiku's first-pass answers only: the threshold decides whether that answer is accepted (§8.2).
  const calibrationItems = questionPreds
    .filter((p) => p.firstPass)
    .map((p) => ({
      confidence: (p.firstPass as { confidence: number }).confidence,
      correct: typeSet(p.firstPass?.conditions).join() === typeSet(p.gold.conditions).join(),
    }));
  const calibration = calibrationItems.length ? calibrate(calibrationItems) : null;
  const gate = evaluateGate(scores, provisionalReasons);
  const costUsd = live?.costUsd ? await live.costUsd() : null;
  await live?.close?.();

  const report = renderReport({
    mode: opts.mode,
    promptVersions: { question: QUESTION_PROMPT_VERSION, description: DESCRIPTION_PROMPT_VERSION },
    threshold: opts.threshold,
    sets: Object.fromEntries(
      sets.map(([name, s]) => [
        name,
        { exists: s.exists, rows: s.rows.length, reviewed: s.rows.filter((r) => r.reviewed).length },
      ]),
    ) as Record<GoldSetName, { exists: boolean; rows: number; reviewed: number }>,
    scores,
    gate,
    calibration,
    notices,
    missingRecordings: missing,
    costUsd,
    liveCalls: live ? liveCalls.live : null,
  });
  if (opts.reportPath) {
    mkdirSync(dirname(opts.reportPath), { recursive: true });
    writeFileSync(opts.reportPath, report);
  }

  const rest = { report, gate, scores, calibration };
  if (missing.length)
    return result(1, `${missing.length} recording(s) missing; run the live eval to refresh them.`, rest);
  if (opts.mode === "live" && gate.passed && !gate.provisional) {
    const passed = `${JSON.stringify({ date: (opts.now?.() ?? new Date()).toISOString(), threshold: opts.threshold, scores: summary(scores) }, null, 2)}\n`;
    for (const v of [QUESTION_PROMPT_VERSION, DESCRIPTION_PROMPT_VERSION]) {
      const path = passedFilePath(v, opts.recordedDir);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, passed);
    }
    log(`Gate passed: wrote PASSED for ${QUESTION_PROMPT_VERSION} and ${DESCRIPTION_PROMPT_VERSION}`);
  }
  if (!gate.passed && !gate.provisional)
    return result(1, `Below the gate: ${gate.failures.join("; ")}`, rest);
  if (gate.provisional)
    return result(
      0,
      `Provisional result (does not block): ${gate.passed ? "gate met" : gate.failures.join("; ")}`,
      rest,
    );
  return result(0, "Gate passed", rest);
}

function summary(s: EvalScores) {
  return {
    typeAccuracy: s.questions?.accuracy ?? null,
    keyFields: s.questions?.keyFields.accuracy ?? null,
    prefilterRecall: s.prefilter?.recall ?? null,
    language: s.language?.accuracy ?? null,
    descriptionRecall: s.descriptions?.recall ?? null,
    descriptionPrecision: s.descriptions?.precision ?? null,
    titlePrecision: s.titles?.precision ?? null,
  };
}

export function parseArgs(argv: string[]): Omit<RunOptions, "liveClient" | "log"> {
  let mode: "recorded" | "live" | null = null;
  let full = false;
  const opts = {
    dataDir: DEFAULT_DATA_DIR,
    recordedDir: DEFAULT_RECORDED,
    reportPath: DEFAULT_REPORT as string | null,
    threshold: SETTING_DEFAULTS["llm.confidence_threshold"],
    escalate: SETTING_DEFAULTS["llm.escalate"],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--recorded" || a === "--live") {
      const m = a === "--live" ? "live" : "recorded";
      if (mode && mode !== m) throw new Error("use either --recorded or --live");
      mode = m;
    } else if (a === "--full") full = true;
    else if (a === "--data") opts.dataDir = value();
    else if (a === "--recorded-dir") opts.recordedDir = value();
    else if (a === "--report") opts.reportPath = value();
    else if (a === "--no-report") opts.reportPath = null;
    else if (a === "--escalate") opts.escalate = true;
    else if (a === "--threshold") {
      const t = Number(value());
      if (!(t >= 0 && t <= 1)) throw new Error("--threshold must be between 0 and 1");
      opts.threshold = t;
    } else if (a === "--") continue;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!mode) throw new Error("choose --recorded or --live");
  if (full && mode !== "live") throw new Error("--full goes with --live");
  return { mode, full, ...opts };
}

/** Live client: real models through the guarded LlmClient. With DATABASE_URL, spend is recorded in llm_usage and the
 * monthly cap applies; without it, an in-memory usage store caps this run at EVAL_MAX_USD (default $1). */
async function createLiveClient(env: NodeJS.ProcessEnv): Promise<LiveClient> {
  const platform = await import("@qualifly/platform");
  const key = env.ANTHROPIC_API_KEY as string;
  const transport = platform.createAnthropicTransport(key);
  if (env.DATABASE_URL) {
    const { createNodeDb } = await import("@qualifly/db");
    const { db, close } = createNodeDb(env.DATABASE_URL);
    const settings = platform.createDbSettings(db, { ttlMs: Number.POSITIVE_INFINITY });
    const usage = platform.createDbUsageStore(db);
    const start = await usage.monthToDateCostUsd(new Date());
    return {
      client: platform.createGuardedLlmClient({ transport, usage, settings }),
      costUsd: async () => (await usage.monthToDateCostUsd(new Date())) - start,
      close,
    };
  }
  const cap = Number(env.EVAL_MAX_USD ?? "1");
  const usage = platform.createFakeUsageStore();
  const settings = platform.createFakeSettings({ "llm.monthly_cap_usd": Number.isFinite(cap) ? cap : 1 });
  return {
    client: platform.createGuardedLlmClient({ transport, usage, settings }),
    costUsd: async () => usage.monthToDateCostUsd(new Date()),
  };
}

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(
      `${err instanceof Error ? err.message : err}\nUsage: eval --recorded | --live [--data dir] [--recorded-dir dir] [--report file] [--threshold n] [--escalate]`,
    );
    return 2;
  }
  if (parsed.mode === "live" && !process.env.ANTHROPIC_API_KEY) {
    console.error("CONFIG_INVALID: --live needs ANTHROPIC_API_KEY");
    return 2;
  }
  const res = await runEval({
    ...parsed,
    ...(parsed.mode === "live" ? { liveClient: () => createLiveClient(process.env) } : {}),
    log: (l) => console.log(l),
  });
  if (res.report) console.log(res.report);
  (res.exitCode === 0 ? console.log : console.error)(res.message);
  return res.exitCode;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
