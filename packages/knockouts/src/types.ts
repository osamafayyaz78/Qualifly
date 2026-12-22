import type { Condition } from "@qualifly/core";
import type { ClassificationMethod, Db, QuestionOption, QuestionStatus } from "@qualifly/db";
import { isProviderAccountError, type LlmClient, type Logger, type Settings } from "@qualifly/platform";
import type { Override } from "./overrides";

/** Everything classification needs (Spec 02 §5.4). */
export interface NormalizeDeps {
  db: Db;
  llm: LlmClient;
  settings: Settings;
  log: Logger;
  now?: () => Date;
  /** Defaults to the checked-in overrides.json. */
  overrides?: Override[];
  /** Recorded on every llm_usage row, so run stats can sum this run's spend. */
  jobRunId?: string;
}

/** The columns of a `questions` row that classification reads. */
export interface QuestionRow {
  id: string;
  textHash: string;
  text: string;
  source: "form" | "description";
  fieldType: string | null;
  options: QuestionOption[] | null;
  status: QuestionStatus;
  method: ClassificationMethod | null;
  attempts: number;
  /** Required on at least one linked form; null when unknown. */
  required?: boolean | null;
}

/** What the LLM-free part of classification decided for one item (no database involved). */
export interface ItemDecision {
  status: QuestionStatus;
  method: ClassificationMethod | null;
  isScreening: boolean | null;
  conditions: Condition[] | null;
  confidence: number | null;
  model: string | null;
  promptVersion: string | null;
  /** Set when the item failed (provider error, invalid JSON, mapping or consistency failure). */
  error: string | null;
  note: string | null;
}

/** Run counters shared by classification, extraction and normalizeAll. */
export interface Counters {
  questionsClassified: number;
  questionsSkipRule: number;
  questionsOverride: number;
  questionsEscalated: number;
  questionsNeedsReview: number;
  questionsFailedAttempts: number;
  descriptionsExtracted: number;
  descriptionsNoCandidates: number;
  requirementsStored: number;
  requirementsDroppedPreferred: number;
  /** Description sentences re-sent to Sonnet (§7.5 step 4). */
  requirementsEscalated: number;
  quoteRejected: number;
  mappingFailures: number;
  /** Mapping error messages with their counts, so each run shows which places or names to add (21 Dec 2026). */
  mappingErrors?: Record<string, number>;
}

/** Counts one mapping error message. */
export function countMappingError(c: Counters, error: string | null | undefined): void {
  if (!error) return;
  const key = error.slice(0, 120);
  c.mappingErrors ??= {};
  c.mappingErrors[key] = (c.mappingErrors[key] ?? 0) + 1;
}

/** The most frequent mapping errors, for job_runs.stats. */
export function topMappingErrors(c: Counters, n = 15): Array<{ error: string; count: number }> {
  return Object.entries(c.mappingErrors ?? {})
    .map(([error, count]) => ({ error, count }))
    .sort((a, b) => b.count - a.count || a.error.localeCompare(b.error))
    .slice(0, n);
}

export function emptyCounters(): Counters {
  return {
    questionsClassified: 0,
    questionsSkipRule: 0,
    questionsOverride: 0,
    questionsEscalated: 0,
    questionsNeedsReview: 0,
    questionsFailedAttempts: 0,
    descriptionsExtracted: 0,
    descriptionsNoCandidates: 0,
    requirementsStored: 0,
    requirementsDroppedPreferred: 0,
    requirementsEscalated: 0,
    quoteRejected: 0,
    mappingFailures: 0,
  };
}

/** Logs and stored errors never exceed 200 characters (§10). */
export function truncate(text: string, max = 200): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** LLM_BUDGET_EXHAUSTED and LLM_PAUSED stop a run (§7.2 step 6); they are never counted as item failures. */
export function isBudgetStop(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "LLM_BUDGET_EXHAUSTED" || code === "LLM_PAUSED";
}

/**
 * A provider-wide failure that stops the run like a budget pause (D36): an authentication, permission or credit
 * error, or the 5th transport failure in a row in one run. No item is charged an attempt for it.
 */
export class ProviderStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderStop";
  }
}

/** Budget stops and provider-wide stops: the run stops starting work and pauses the rest. */
export function isRunStop(err: unknown): boolean {
  return isBudgetStop(err) || err instanceof ProviderStop || isProviderAccountError(err);
}

/**
 * Failures of one call that are retried on a later run (§7.4 step 7). Anything else (the database, a run stop)
 * throws.
 */
export function isCallFailure(err: unknown): boolean {
  if (isRunStop(err)) return false;
  const code = (err as { code?: unknown } | null)?.code;
  return code === "LLM_FAILED" || code === "UPSTREAM_FAILED" || code === "RATE_LIMITED";
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
