/**
 * Recorded model responses (Spec 02 §8.3, Q10): `recorded/<prompt-version>/<item-hash>.json` holds every call one
 * gold item needed. `--live` records them through the real LlmClient; `--recorded` replays them with no network and
 * no secret, and a missing recording fails the run.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AppError } from "@qualifly/core";
import { sha256Hex } from "@qualifly/knockouts";
import {
  type CompleteJsonRequest,
  type CompleteJsonResult,
  DEFAULT_MODELS,
  type LlmClient,
} from "@qualifly/platform";
import { z } from "zod";

export const DEFAULT_RECORDED_DIR = fileURLToPath(new URL("../recorded/", import.meta.url));

const RecordedCall = z.object({
  purpose: z.string(),
  model: z.enum(["small", "large"]),
  /** sha256 of system + "\n\n" + prompt. */
  promptHash: z.string(),
  /** The validated JSON value, or null when the call failed. */
  response: z.unknown(),
  modelId: z.string().nullable(),
  error: z.string().nullable(),
  /** sha256 of the request settings that shape the answer (output-token limit, caching). Absent in recordings
   * made before 21 Dec 2026: those match any settings. */
  requestHash: z.string().optional(),
});
export type RecordedCall = z.infer<typeof RecordedCall>;

export const Recording = z.object({
  promptVersion: z.string(),
  kind: z.enum(["question", "description"]),
  itemId: z.string(),
  calls: z.array(RecordedCall),
});
export type Recording = z.infer<typeof Recording>;

/** Thrown when replay needs a response that was never recorded. Not an LLM failure: it fails the eval run. */
export class MissingRecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingRecordingError";
  }
}

/** The file name of an item: a hash of its kind and model input, so edits to a gold row's input re-record it. */
export async function itemHash(kind: "question" | "description", input: unknown): Promise<string> {
  return (await sha256Hex(`${kind}\n${JSON.stringify(input)}`)).slice(0, 32);
}

export const promptHash = (system: string, prompt: string) => sha256Hex(`${system}\n\n${prompt}`);

/** Request settings that change the answer without changing the prompt text. */
export const requestHash = (req: { maxOutputTokens: number; cacheSystem?: boolean }) =>
  sha256Hex(JSON.stringify({ maxOutputTokens: req.maxOutputTokens, cacheSystem: req.cacheSystem === true }));

/** The recorded call for this request: one with the same request settings first, else an older one without them. */
export function findCall(
  calls: RecordedCall[] | undefined,
  req: Parameters<typeof callMatches>[1],
  hashes: { prompt: string; request: string },
): RecordedCall | undefined {
  const matching = (calls ?? []).filter((c) => callMatches(c, req, hashes));
  return matching.find((c) => c.requestHash === hashes.request) ?? matching[0];
}

/**
 * Whether a recorded call answers this request: same purpose, tier and prompt text, answered by the model now
 * configured for that tier (a failed call has no model id and replays as the same failure), and, when recorded,
 * the same request settings. So a model swap or a new output-token limit is re-recorded even without a new prompt
 * version, and the gate never passes on another model's answers.
 */
export function callMatches(
  c: RecordedCall,
  req: {
    purpose: string;
    model: keyof typeof DEFAULT_MODELS;
    maxOutputTokens: number;
    cacheSystem?: boolean;
  },
  hashes: { prompt: string; request: string },
  models: Record<keyof typeof DEFAULT_MODELS, string> = DEFAULT_MODELS,
): boolean {
  return (
    c.purpose === req.purpose &&
    c.model === req.model &&
    c.promptHash === hashes.prompt &&
    (c.modelId === null || c.modelId === models[req.model]) &&
    (c.requestHash === undefined || c.requestHash === hashes.request)
  );
}

export function recordingPath(dir: string, promptVersion: string, hash: string): string {
  return join(dir, promptVersion, `${hash}.json`);
}

export function readRecording(path: string): Recording | null {
  if (!existsSync(path)) return null;
  return Recording.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function writeRecording(path: string, rec: Recording): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(rec, null, 2)}\n`);
}

/** Replays one item's calls; any call not in the recording throws MissingRecordingError. */
export function replayClient(rec: Recording | null, label: string): LlmClient {
  const withMeta = async <S extends z.ZodType>(
    req: CompleteJsonRequest<S>,
  ): Promise<CompleteJsonResult<z.infer<S>>> => {
    const hashes = { prompt: await promptHash(req.system, req.prompt), request: await requestHash(req) };
    const hit = findCall(rec?.calls, req, hashes);
    if (!hit)
      throw new MissingRecordingError(`no recorded ${req.purpose} (${req.model}) response for ${label}`);
    if (hit.error !== null) throw new AppError("LLM_FAILED", hit.error, 502);
    return { value: req.schema.parse(hit.response), model: hit.modelId ?? req.model };
  };
  return { completeJsonWithMeta: withMeta, completeJson: async (req) => (await withMeta(req)).value };
}

/** Wraps a live client and records every call into `calls`. */
export function recordingClient(live: LlmClient, calls: RecordedCall[]): LlmClient {
  const withMeta = async <S extends z.ZodType>(
    req: CompleteJsonRequest<S>,
  ): Promise<CompleteJsonResult<z.infer<S>>> => {
    const hash = await promptHash(req.system, req.prompt);
    const reqHash = await requestHash(req);
    try {
      const res = await live.completeJsonWithMeta(req);
      calls.push({
        purpose: req.purpose,
        model: req.model,
        promptHash: hash,
        response: res.value,
        modelId: res.model,
        error: null,
        requestHash: reqHash,
      });
      return res;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "LLM_FAILED")
        calls.push({
          purpose: req.purpose,
          model: req.model,
          promptHash: hash,
          response: null,
          modelId: null,
          error: (err as Error).message.slice(0, 200),
          requestHash: reqHash,
        });
      throw err;
    }
  };
  return { completeJsonWithMeta: withMeta, completeJson: async (req) => (await withMeta(req)).value };
}

/**
 * The recording to save in fill mode: every existing call in its place (replaced by this run's call with the same
 * purpose, model and prompt hash, e.g. a retried failure), then the calls that are new. A recording only grows, so a
 * later run with another threshold still finds the calls it needs, and an unchanged item is rewritten byte for byte.
 */
export function mergeCalls(existing: Recording | null, calls: RecordedCall[]): RecordedCall[] {
  const key = (c: RecordedCall) =>
    [c.purpose, c.model, c.promptHash, c.modelId ?? "", c.requestHash ?? ""].join("\u0000");
  const thisRun = new Map(calls.map((c) => [key(c), c]));
  const old = existing?.calls ?? [];
  const oldKeys = new Set(old.map(key));
  return [...old.map((c) => thisRun.get(key(c)) ?? c), ...calls.filter((c) => !oldKeys.has(key(c)))];
}

/**
 * Fill mode (the default for `--live`): a call already in the item's recording, with the same purpose, model and
 * prompt hash, is replayed for free, a recorded failure as the same failure (so a call that keeps failing is not paid
 * for on every run; `--full` retries everything). Only new or changed calls go to the live client. `counter.live`
 * counts the paid calls.
 */
export function fillClient(
  existing: Recording | null,
  live: LlmClient,
  calls: RecordedCall[],
  counter: { live: number },
): LlmClient {
  const recorder = recordingClient(live, calls);
  const withMeta = async <S extends z.ZodType>(
    req: CompleteJsonRequest<S>,
  ): Promise<CompleteJsonResult<z.infer<S>>> => {
    const hashes = { prompt: await promptHash(req.system, req.prompt), request: await requestHash(req) };
    const hit = findCall(existing?.calls, req, hashes);
    if (hit?.error) {
      calls.push(hit);
      throw new AppError("LLM_FAILED", hit.error, 502);
    }
    if (hit) {
      const value = req.schema.safeParse(hit.response);
      if (value.success) {
        calls.push(hit);
        return { value: value.data, model: hit.modelId ?? req.model };
      }
    }
    counter.live++;
    return recorder.completeJsonWithMeta(req);
  };
  return { completeJsonWithMeta: withMeta, completeJson: async (req) => (await withMeta(req)).value };
}

/** `recorded/<version>/PASSED`: written by a live run whose gate passed on a fully reviewed set (§7.10). */
export function passedFilePath(promptVersion: string, dir = DEFAULT_RECORDED_DIR): string {
  return join(dir, promptVersion, "PASSED");
}

/** True when every given prompt version has a PASSED file. `normalize --reclassify` refuses otherwise. */
export function hasPassed(promptVersions: string[], dir = DEFAULT_RECORDED_DIR): boolean {
  return promptVersions.every((v) => existsSync(passedFilePath(v, dir)));
}
