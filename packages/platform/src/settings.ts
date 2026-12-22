import { type Db, inArray, settings as settingsTable } from "@qualifly/db";
import type { Logger } from "./logger";

/** Runtime switches stored in the `settings` table (Spec 00 §6.2). */
export interface SettingValues {
  "sources.greenhouse.enabled": boolean;
  "sources.lever.enabled": boolean;
  "sources.ashby.enabled": boolean;
  "sources.workable.enabled": boolean;
  "llm.paused": boolean;
  "llm.monthly_cap_usd": number;
  "llm.confidence_threshold": number;
  /** D44: re-ask the large model (Sonnet) when Haiku's confidence is below the threshold. Off: those items go to
   * needs_review instead. */
  "llm.escalate": boolean;
  /** Spec 02 §7.2: LLM calls in flight at once during `normalize`. */
  "llm.concurrency": number;
  /** Spec 02 §7.2: minutes of LLM work per `normalize` run. */
  "normalize.max_minutes": number;
}
export type SettingKey = keyof SettingValues;

/** Used when a row is missing, so a fresh database still behaves sensibly. */
export const SETTING_DEFAULTS: SettingValues = {
  "sources.greenhouse.enabled": true,
  "sources.lever.enabled": true,
  "sources.ashby.enabled": true,
  "sources.workable.enabled": true,
  "llm.paused": false,
  // D36: $8 of the $10 prepaid credit, leaving room for live evals (their spend is not in llm_usage).
  "llm.monthly_cap_usd": 8,
  "llm.confidence_threshold": 0.55, // D41: calibrated by the live eval (was 0.7)
  "llm.escalate": false, // D44: no Sonnet calls (they were 55% of the first full run's cost)
  "llm.concurrency": 8,
  "normalize.max_minutes": 45,
};

export interface Settings {
  get<K extends SettingKey>(key: K): Promise<SettingValues[K]>;
}

/**
 * Reads all settings in one query and caches them. Workers: ttlMs 60_000 (Spec 00 §5.6).
 * Jobs: ttlMs Infinity (read once at start).
 */
export function createDbSettings(
  db: Db,
  opts: { ttlMs?: number; now?: () => number; log?: Logger } = {},
): Settings {
  const ttl = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  let cache: { at: number; values: SettingValues } | null = null;

  const load = async (): Promise<SettingValues> => {
    const keys = Object.keys(SETTING_DEFAULTS) as SettingKey[];
    const rows = await db.select().from(settingsTable).where(inArray(settingsTable.key, keys));
    const values = { ...SETTING_DEFAULTS } as Record<string, unknown>;
    for (const r of rows) {
      const fallback = values[r.key];
      if (typeof r.value === typeof fallback) {
        values[r.key] = r.value;
        continue;
      }
      opts.log?.warn("settings: stored value has the wrong type; using a safe value", { key: r.key });
      // Fail safe: anything stored for llm.paused other than the boolean false means paused.
      if (r.key === "llm.paused") values[r.key] = true;
    }
    return values as unknown as SettingValues;
  };

  return {
    async get(key) {
      if (!cache || now() - cache.at >= ttl) cache = { at: now(), values: await load() };
      return cache.values[key];
    },
  };
}

/** In-memory settings for tests. */
export function createFakeSettings(overrides: Partial<SettingValues> = {}): Settings & {
  set<K extends SettingKey>(key: K, value: SettingValues[K]): void;
} {
  const values: SettingValues = { ...SETTING_DEFAULTS, ...overrides };
  return {
    get: async (key) => values[key],
    set: (key, value) => {
      values[key] = value;
    },
  };
}
