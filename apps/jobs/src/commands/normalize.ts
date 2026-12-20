import { AppError } from "@qualifly/core";
import { eq, questions, sql } from "@qualifly/db";
import { hasPassed } from "@qualifly/evals";
import {
  DESCRIPTION_PROMPT_VERSION,
  listNeedsReview,
  type NeedsReviewItem,
  type NormalizeOptions,
  normalizeAll,
  QUESTION_PROMPT_VERSION,
} from "@qualifly/knockouts";
import {
  createAnthropicTransport,
  createDbUsageStore,
  createGuardedLlmClient,
  type LlmClient,
} from "@qualifly/platform";
import type { Command, JobContext } from "../context";

/** `--limit N`, `--posting <id>`, `--reclassify` (Spec 02 §5.7). */
export function parseNormalizeArgs(args: string[]): NormalizeOptions {
  const opts: NormalizeOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const value = (name: string) => {
      const v = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++i];
      if (!v) throw new Error(`${name} needs a value`);
      return v;
    };
    if (arg === "--reclassify") opts.reclassify = true;
    else if (arg === "--limit" || arg.startsWith("--limit=")) {
      const n = Number(value("--limit"));
      if (!Number.isInteger(n) || n < 1) throw new Error("--limit expects a positive whole number");
      opts.limit = n;
    } else if (arg === "--posting" || arg.startsWith("--posting=")) {
      const id = value("--posting");
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("--posting expects a posting id (UUID)");
      opts.postingId = id;
    } else throw new Error(`Unknown normalize argument: ${arg}`);
  }
  return opts;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 160);

/** Up to 50 questions awaiting a human decision, for the Actions summary (§7.8). */
export function renderNeedsReview(items: NeedsReviewItem[], total: number): string {
  if (total === 0) return "";
  const out = [
    `#### Questions needing review (${total})`,
    "",
    "Decide them in `packages/knockouts/overrides.json` through a pull request.",
    "",
    "| Source | Question | Current best guess | Hash |",
    "|---|---|---|---|",
    ...items.map((i) => `| ${i.source} | ${cell(i.text)} | ${cell(i.guess)} | \`${i.textHash}\` |`),
  ];
  if (total > items.length) out.push("", `…and ${total - items.length} more.`);
  return `${out.join("\n")}\n`;
}

/** The guarded client from ANTHROPIC_API_KEY; CONFIG_INVALID when the key is missing. */
export function buildLlmClient(ctx: Pick<JobContext, "env" | "db" | "settings">): LlmClient {
  const key = ctx.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new AppError("CONFIG_INVALID", "ANTHROPIC_API_KEY is not set; normalize needs it", 500);
  return createGuardedLlmClient({
    transport: createAnthropicTransport(key),
    usage: createDbUsageStore(ctx.db),
    settings: ctx.settings,
  });
}

/** The normalize command; the client, the run and the PASSED check can be replaced in tests. */
export function makeNormalizeCommand(
  overrides: {
    llm?: LlmClient;
    normalize?: typeof normalizeAll;
    hasPassed?: (versions: string[]) => boolean;
  } = {},
): Command {
  return async (ctx, args) => {
    const opts = parseNormalizeArgs(args);
    const llm = overrides.llm ?? buildLlmClient(ctx);
    if (opts.reclassify) {
      const versions = [QUESTION_PROMPT_VERSION, DESCRIPTION_PROMPT_VERSION];
      if (!(overrides.hasPassed ?? hasPassed)(versions))
        throw new AppError(
          "CONFIG_INVALID",
          `Refusing --reclassify: the live eval has not passed for ${versions.join(" and ")} ` +
            "(no packages/evals/recorded/<version>/PASSED). Run the evals workflow first.",
          400,
        );
    }
    const stats = await (overrides.normalize ?? normalizeAll)(
      { db: ctx.db, llm, settings: ctx.settings, log: ctx.log, jobRunId: ctx.jobRunId },
      opts,
    );
    if (stats.stopReason) {
      const rest = stats.budgetPaused
        ? " The remaining postings are `budget_paused` and continue on the next run."
        : "";
      ctx.addSummary(`> ⚠️ **Normalize stopped early:** ${cell(stats.stopReason)}.${rest}\n`);
    }
    const [count] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(questions)
      .where(eq(questions.status, "needs_review"));
    const details = renderNeedsReview(await listNeedsReview({ db: ctx.db }, 50), count?.n ?? 0);
    if (details) ctx.addSummary(details);
    return { ...stats };
  };
}

/** Daily normalization after the crawl (Spec 02 §7.2). */
export const normalize: Command = makeNormalizeCommand();
