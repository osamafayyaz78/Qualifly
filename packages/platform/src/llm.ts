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
  /** Send `system` as one text block with cache_control { type: "ephemeral" } (5-minute cache, Spec 02 §5.2). */
  cacheSystem?: boolean;
}

/** A validated value and the model id that actually answered (Spec 02 §5.2). */
export interface CompleteJsonResult<T> {
  value: T;
  model: string;
}

/** The only way any code calls an LLM (Spec 00 §5.6). */
export interface LlmClient {
  completeJson<S extends z.ZodType>(req: CompleteJsonRequest<S>): Promise<z.infer<S>>;
  /** Same as completeJson (budget guard, retry, validation), and also returns the model id used. */
  completeJsonWithMeta<S extends z.ZodType>(
    req: CompleteJsonRequest<S>,
  ): Promise<CompleteJsonResult<z.infer<S>>>;
}

/**
 * USD per million tokens. `longContext` applies when a call's whole prompt (input + cache write + cache read)
 * exceeds `threshold` tokens.
 */
export interface ModelPrice {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  longContext?: { threshold: number; input: number; output: number; cacheWrite: number; cacheRead: number };
}

/**
 * Anthropic list prices, checked 19 Dec 2026 (platform.claude.com pricing, Spec 02 §3). Cache write is the
 * 5-minute cache. Opus is priced at 1.25× / 0.1× of input for cache write / hit; Spec 02 does not use it.
 */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cacheWrite: 0.125,
    cacheRead: 0.01,
    longContext: { threshold: 100_000, input: 0.5, output: 2.5, cacheWrite: 0.625, cacheRead: 0.05 },
  },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.4 },
};

export const DEFAULT_MODELS: Record<ModelTier, string> = {
  small: "claude-haiku-5-5",
  large: "claude-sonnet-5-5",
};

export interface TokenCounts {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

/**
 * Cost of one call in USD. The long-context price applies to every token kind when the total prompt
 * (input + cache write + cache read) exceeds the threshold. The (price, input, output) form is kept for callers
 * without cache tokens.
 */
export function costUsd(price: ModelPrice, tokens: TokenCounts): number;
export function costUsd(price: ModelPrice, inputTokens: number, outputTokens: number): number;
export function costUsd(price: ModelPrice, a: TokenCounts | number, outputTokens = 0): number {
  const t: TokenCounts =
    typeof a === "number" ? { input: a, output: outputTokens, cacheWrite: 0, cacheRead: 0 } : a;
  const prompt = t.input + t.cacheWrite + t.cacheRead;
  const p = price.longContext && prompt > price.longContext.threshold ? price.longContext : price;
  return (
    (t.input * p.input + t.output * p.output + t.cacheWrite * p.cacheWrite + t.cacheRead * p.cacheRead) /
    1_000_000
  );
}

export interface UsageRecord {
  purpose: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Prompt-cache tokens (Spec 02 §5.2); 0 when absent. */
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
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
        cacheWriteTokens: u.cacheWriteTokens ?? 0,
        cacheReadTokens: u.cacheReadTokens ?? 0,
        costUsd: u.costUsd.toFixed(6),
        ok: u.ok,
        jobRunId: u.jobRunId ?? null,
      });
    },
  };
}

export interface TransportRequest {
  model: string;
  system: string;
  prompt: string;
  maxOutputTokens: number;
  /** Send `system` as a cached text block. */
  cacheSystem?: boolean;
}

export interface TransportResponse {
  text: string;
  /** Uncached input tokens. */
  inputTokens: number;
  outputTokens: number;
  /** usage.cache_creation_input_tokens; 0 when absent. */
  cacheWriteTokens?: number;
  /** usage.cache_read_input_tokens; 0 when absent. */
  cacheReadTokens?: number;
  /** The model id that answered, when the provider reports it. */
  model?: string;
}

/** What the guarded client needs from a provider: one text completion with token counts. */
export interface LlmTransport {
  complete(req: TransportRequest): Promise<TransportResponse>;
}

/** The Messages API request body for one transport call (exported for tests). */
export function anthropicRequestBody(req: TransportRequest): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    system: req.cacheSystem
      ? [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }]
      : req.system,
    messages: [{ role: "user", content: req.prompt }],
  };
}

/** Reads text and token counts (including prompt-cache tokens) from a Messages API response. */
export function readAnthropicResponse(res: Anthropic.Message): TransportResponse {
  const text = res.content
    .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
  return {
    text,
    inputTokens: res.usage.input_tokens,
    outputTokens: res.usage.output_tokens,
    cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
    model: res.model,
  };
}

/**
 * Retries per request for rate limits (429), overload and network errors. The SDK waits as long as the provider's
 * `retry-after` says, or backs off up to 8 s. Its default of 2 was too few: the 22 Dec 2026 run sat at the account's
 * output-tokens-per-minute limit, and five calls that ran out of retries together stopped it (D46). A waiting call
 * keeps its concurrency slot, so the run slows down to the limit instead of failing.
 */
export const PROVIDER_MAX_RETRIES = 8;

export function createAnthropicTransport(
  apiKey: string,
  opts: { fetch?: typeof fetch; maxRetries?: number } = {},
): LlmTransport {
  const client = new Anthropic({
    apiKey,
    maxRetries: opts.maxRetries ?? PROVIDER_MAX_RETRIES,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  return {
    async complete(req) {
      return readAnthropicResponse(await client.messages.create(anthropicRequestBody(req)));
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

  const completeJsonWithMeta = async <S extends z.ZodType>(
    req: CompleteJsonRequest<S>,
  ): Promise<CompleteJsonResult<z.infer<S>>> => {
    const model = models[req.model];
    const price = prices[model] as ModelPrice;
    let lastProblem = "";

    for (let attempt = 1; attempt <= 2; attempt++) {
      await guard();
      let result: TransportResponse;
      try {
        result = await opts.transport.complete({
          model,
          system: req.system + JSON_INSTRUCTION,
          prompt: req.prompt,
          maxOutputTokens: req.maxOutputTokens,
          ...(req.cacheSystem ? { cacheSystem: true } : {}),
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
          transportFailureDetails(err),
        );
      }

      const parsed = parseJson(result.text);
      const valid = parsed.ok ? req.schema.safeParse(parsed.value) : null;
      const ok = Boolean(valid?.success);
      const cacheWriteTokens = result.cacheWriteTokens ?? 0;
      const cacheReadTokens = result.cacheReadTokens ?? 0;
      await opts.usage.record({
        purpose: req.purpose,
        model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        cacheWriteTokens,
        cacheReadTokens,
        costUsd: costUsd(price, {
          input: result.inputTokens,
          output: result.outputTokens,
          cacheWrite: cacheWriteTokens,
          cacheRead: cacheReadTokens,
        }),
        ok,
        jobRunId: req.jobRunId,
      });
      if (valid?.success) return { value: valid.data, model: result.model ?? model };
      lastProblem = parsed.ok
        ? "response did not match the schema"
        : `response was not valid JSON (starts ${JSON.stringify(result.text.slice(0, 80))}, ${result.outputTokens} output tokens)`;
    }
    throw new AppError("LLM_FAILED", `LLM ${lastProblem} after 2 attempts`, 502);
  };

  return {
    completeJsonWithMeta,
    async completeJson(req) {
      return (await completeJsonWithMeta(req)).value;
    },
  };
}

/** `details` of an LLM_FAILED raised by the transport (not by validation): the provider's HTTP status, if any. */
export interface TransportFailureDetails {
  transport: true;
  status: number | null;
}

function transportFailureDetails(err: unknown): TransportFailureDetails {
  const status = (err as { status?: unknown } | null)?.status;
  return { transport: true, status: typeof status === "number" ? status : null };
}

/**
 * True for provider errors that no retry of another item can fix: authentication or permission (401/403), or an
 * exhausted credit balance / billing problem (400/402 whose message mentions credit or billing). Spec 02 stops the
 * whole run on these instead of counting them against items.
 */
export function isProviderAccountError(err: unknown): boolean {
  const e = err as { code?: unknown; details?: unknown; message?: unknown } | null;
  if (e?.code !== "LLM_FAILED") return false;
  const d = e.details as Partial<TransportFailureDetails> | undefined;
  if (!d?.transport) return false;
  const message = typeof e.message === "string" ? e.message : "";
  if (d.status === 401 || d.status === 403) return true;
  if ((d.status === 400 || d.status === 402 || d.status === null) && /credit balance|billing/i.test(message))
    return true;
  return false;
}

/** True for an LLM_FAILED raised by the transport (network, provider error), not by JSON validation. */
export function isTransportFailure(err: unknown): boolean {
  const e = err as { code?: unknown; details?: unknown } | null;
  return (
    e?.code === "LLM_FAILED" &&
    Boolean((e.details as Partial<TransportFailureDetails> | undefined)?.transport)
  );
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
export function createFakeTransport(
  responses: Array<string | Error>,
  tokens: { input: number; output: number; cacheWrite?: number; cacheRead?: number } = {
    input: 100,
    output: 20,
  },
) {
  const calls: Array<{
    model: string;
    system: string;
    prompt: string;
    cacheSystem: boolean;
    maxOutputTokens: number;
  }> = [];
  const transport: LlmTransport = {
    async complete(req) {
      calls.push({
        model: req.model,
        system: req.system,
        prompt: req.prompt,
        cacheSystem: req.cacheSystem === true,
        maxOutputTokens: req.maxOutputTokens,
      });
      const next = responses.shift();
      if (next === undefined) throw new Error("FakeTransport: no scripted response left");
      if (next instanceof Error) throw next;
      return {
        text: next,
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        cacheWriteTokens: tokens.cacheWrite ?? 0,
        cacheReadTokens: tokens.cacheRead ?? 0,
        model: req.model,
      };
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
