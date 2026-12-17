import Anthropic from "@anthropic-ai/sdk";
import { AppError, newId } from "@qualifly/core";
import { type Db, gte, llmUsage, sql } from "@qualifly/db";
import type { z } from "zod";
import type { Settings } from "./settings";

export type ModelTier = "small" | "large";

export interface CompleteJsonRequest<S extends z.ZodType> {
  /** Recorded in llm_usage, e.g. "classify_question". */
  purpose: string;
  model: ModelTier;
  system: string;
  prompt: string;
  /** The response must be JSON matching this schema. */
  schema: S;
  maxOutputTokens: number;
  jobRunId?: string;
}

/** The only way any code calls an LLM (Spec 00 §5.6). */
export interface LlmClient {
  completeJson<S extends z.ZodType>(req: CompleteJsonRequest<S>): Promise<z.infer<S>>;
}

/** USD per million tokens. `longContext` applies when a call's input exceeds `threshold` tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  longContext?: { threshold: number; input: number; output: number };
}

/** Anthropic list prices, checked 17 Dec 2026 (platform.claude.com/docs/en/about-claude/pricing). */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    longContext: { threshold: 100_000, input: 0.5, output: 2.5 },
  },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export const DEFAULT_MODELS: Record<ModelTier, string> = {
  small: "claude-haiku-5-5",
  large: "claude-sonnet-5-5",
};

export function costUsd(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  const p =
    price.longContext && inputTokens > price.longContext.threshold
      ? { input: price.longContext.input, output: price.longContext.output }
      : price;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

export interface UsageRecord {
  purpose: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ok: boolean;
  jobRunId?: string;
}

/** Where usage is recorded and summed. */
export interface UsageStore {
  monthToDateCostUsd(now: Date): Promise<number>;
  record(u: UsageRecord): Promise<void>;
}

export function createDbUsageStore(db: Db): UsageStore {
  return {
    async monthToDateCostUsd(now) {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const [row] = await db
        .select({ total: sql<string>`coalesce(sum(${llmUsage.costUsd}), 0)` })
        .from(llmUsage)
        .where(gte(llmUsage.at, start));
      return Number(row?.total ?? 0);
    },
    async record(u) {
      await db.insert(llmUsage).values({
        id: newId(),
        purpose: u.purpose,
        model: u.model,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        costUsd: u.costUsd.toFixed(6),
        ok: u.ok,
        jobRunId: u.jobRunId ?? null,
      });
    },
  };
}

/** What the guarded client needs from a provider: one text completion with token counts. */
export interface LlmTransport {
  complete(req: { model: string; system: string; prompt: string; maxOutputTokens: number }): Promise<{
    text: string;
    inputTokens: number;
    outputTokens: number;
  }>;
}

export function createAnthropicTransport(apiKey: string): LlmTransport {
  const client = new Anthropic({ apiKey });
  return {
    async complete({ model, system, prompt, maxOutputTokens }) {
      const res = await client.messages.create({
        model,
        max_tokens: maxOutputTokens,
        system,
        messages: [{ role: "user", content: prompt }],
      });
      const text = res.content
        .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("");
      return { text, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
    },
  };
}

const JSON_INSTRUCTION = "\n\nRespond with a single JSON value only. No prose, no markdown code fences.";

/**
 * Budget-guarded client (Spec 00 §5.6):
 * 1. llm.paused → LLM_PAUSED
 * 2. month-to-date spend ≥ llm.monthly_cap_usd → LLM_BUDGET_EXHAUSTED
 * 3. call, recording usage whether it succeeds or fails
 * 4. validate JSON with the schema; retry once, then LLM_FAILED
 */
export function createGuardedLlmClient(opts: {
  transport: LlmTransport;
  usage: UsageStore;
  settings: Settings;
  models?: Record<ModelTier, string>;
  prices?: Record<string, ModelPrice>;
  now?: () => Date;
}): LlmClient {
  const models = opts.models ?? DEFAULT_MODELS;
  const prices = opts.prices ?? DEFAULT_PRICES;
  const now = opts.now ?? (() => new Date());

  for (const m of Object.values(models)) {
    if (!prices[m]) throw new AppError("CONFIG_INVALID", `No price configured for model ${m}`, 500);
  }

  const guard = async () => {
    if (await opts.settings.get("llm.paused")) throw new AppError("LLM_PAUSED", "LLM calls are paused", 503);
    const cap = await opts.settings.get("llm.monthly_cap_usd");
    const spent = await opts.usage.monthToDateCostUsd(now());
    if (spent >= cap) {
      throw new AppError(
        "LLM_BUDGET_EXHAUSTED",
        `Monthly LLM budget of $${cap} reached ($${spent.toFixed(4)} spent)`,
        503,
      );
    }
  };

  return {
    async completeJson(req) {
      const model = models[req.model];
      const price = prices[model] as ModelPrice;
      let lastProblem = "";

      for (let attempt = 1; attempt <= 2; attempt++) {
        await guard();
        let result: Awaited<ReturnType<LlmTransport["complete"]>>;
        try {
          result = await opts.transport.complete({
            model,
            system: req.system + JSON_INSTRUCTION,
            prompt: req.prompt,
            maxOutputTokens: req.maxOutputTokens,
          });
        } catch (err) {
          await opts.usage.record({
            purpose: req.purpose,
            model,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            ok: false,
            jobRunId: req.jobRunId,
          });
          throw new AppError(
            "LLM_FAILED",
            `LLM request failed: ${err instanceof Error ? err.message : err}`,
            502,
          );
        }

        const parsed = parseJson(result.text);
        const valid = parsed.ok ? req.schema.safeParse(parsed.value) : null;
        const ok = Boolean(valid?.success);
        await opts.usage.record({
          purpose: req.purpose,
          model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd: costUsd(price, result.inputTokens, result.outputTokens),
          ok,
          jobRunId: req.jobRunId,
        });
        if (valid?.success) return valid.data;
        lastProblem = parsed.ok ? "response did not match the schema" : "response was not valid JSON";
      }
      throw new AppError("LLM_FAILED", `LLM ${lastProblem} after 2 attempts`, 502);
    },
  };
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

/** Scripted transport for tests: returns the queued responses in order and records every call. */
export function createFakeTransport(responses: Array<string | Error>, tokens = { input: 100, output: 20 }) {
  const calls: Array<{ model: string; system: string; prompt: string }> = [];
  const transport: LlmTransport = {
    async complete(req) {
      calls.push({ model: req.model, system: req.system, prompt: req.prompt });
      const next = responses.shift();
      if (next === undefined) throw new Error("FakeTransport: no scripted response left");
      if (next instanceof Error) throw next;
      return { text: next, inputTokens: tokens.input, outputTokens: tokens.output };
    },
  };
  return { transport, calls };
}

/** In-memory usage store for tests. */
export function createFakeUsageStore(initialSpendUsd = 0): UsageStore & { records: UsageRecord[] } {
  const records: UsageRecord[] = [];
  return {
    records,
    async monthToDateCostUsd() {
      return initialSpendUsd + records.reduce((s, r) => s + r.costUsd, 0);
    },
    async record(u) {
      records.push(u);
    },
  };
}

/** A complete fake LlmClient (with a working budget guard) for other packages' tests. */
export function createFakeLlmClient(
  responses: Array<string | Error>,
  opts: { settings: Settings; initialSpendUsd?: number },
) {
  const { transport, calls } = createFakeTransport(responses);
  const usage = createFakeUsageStore(opts.initialSpendUsd);
  const client = createGuardedLlmClient({ transport, usage, settings: opts.settings });
  return { client, calls, usage };
}
