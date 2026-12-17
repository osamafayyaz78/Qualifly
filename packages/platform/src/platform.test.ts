import { AppError } from "@qualifly/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  costUsd,
  createCrypto,
  createDbSettings,
  createFakeBlobStore,
  createFakeSettings,
  createFakeTransport,
  createFakeUsageStore,
  createGuardedLlmClient,
  createLogger,
  createR2BindingBlobStore,
  DEFAULT_PRICES,
  EnvParts,
  loadEnv,
  type R2BucketLike,
} from "./index";

const key = (fill: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)));

describe("crypto", () => {
  const current = { version: 2, keyBase64: key(7) };
  const previous = { version: 1, keyBase64: key(3) };

  it("round-trips and marks the key version", async () => {
    const c = createCrypto({ current });
    const token = await c.encrypt("Authorized in: PK");
    expect(token.startsWith("v2.")).toBe(true);
    expect(await c.decrypt(token)).toBe("Authorized in: PK");
  });

  it("uses a different IV every call", async () => {
    const c = createCrypto({ current });
    expect(await c.encrypt("same")).not.toBe(await c.encrypt("same"));
  });

  it("rejects a tampered token", async () => {
    const c = createCrypto({ current });
    const token = await c.encrypt("secret");
    const last = token.at(-2) === "A" ? "B" : "A";
    const tampered = `${token.slice(0, -2)}${last}${token.at(-1)}`;
    await expect(c.decrypt(tampered)).rejects.toThrow();
  });

  it("rejects an unknown key version", async () => {
    const c = createCrypto({ current });
    await expect(c.decrypt("v9.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("still decrypts values written with a previous key after rotation", async () => {
    const old = createCrypto({ current: previous });
    const token = await old.encrypt("old data");
    const rotated = createCrypto({ current, previous: [previous] });
    expect(await rotated.decrypt(token)).toBe("old data");
  });
});

describe("loadEnv", () => {
  const schema = z.object({
    DATABASE_URL: EnvParts.databaseUrl,
    PROFILE_ENCRYPTION_KEY: EnvParts.encryptionKey,
  });

  it("returns parsed values", () => {
    const env = loadEnv(schema, { DATABASE_URL: "postgres://x", PROFILE_ENCRYPTION_KEY: key(1) });
    expect(env.DATABASE_URL).toBe("postgres://x");
  });

  it("reports every bad variable at once", () => {
    try {
      loadEnv(schema, { DATABASE_URL: "mysql://x", PROFILE_ENCRYPTION_KEY: "short" });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe("CONFIG_INVALID");
      expect((err as AppError).message).toContain("DATABASE_URL");
      expect((err as AppError).message).toContain("PROFILE_ENCRYPTION_KEY");
    }
  });
});

describe("settings", () => {
  it("caches for the TTL, then reloads", async () => {
    let queries = 0;
    let t = 0;
    let cap = 10;
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: async () => {
            queries++;
            return [{ key: "llm.monthly_cap_usd", value: cap }];
          },
        }),
      }),
    } as never;
    const s = createDbSettings(fakeDb, { ttlMs: 60_000, now: () => t });
    expect(await s.get("llm.monthly_cap_usd")).toBe(10);
    cap = 25;
    t = 59_999;
    expect(await s.get("llm.monthly_cap_usd")).toBe(10);
    t = 60_000;
    expect(await s.get("llm.monthly_cap_usd")).toBe(25);
    expect(queries).toBe(2);
  });

  it("falls back to defaults for missing rows and wrong types", async () => {
    const fakeDb = {
      select: () => ({ from: () => ({ where: async () => [{ key: "llm.paused", value: "yes" }] }) }),
    } as never;
    const s = createDbSettings(fakeDb);
    expect(await s.get("llm.paused")).toBe(false);
    expect(await s.get("llm.confidence_threshold")).toBe(0.7);
  });
});

describe("LlmClient budget guard", () => {
  const schema = z.object({ type: z.string() });
  const req = {
    purpose: "test",
    model: "small" as const,
    system: "s",
    prompt: "p",
    schema,
    maxOutputTokens: 100,
  };

  it("returns validated JSON and records usage with cost", async () => {
    const { transport } = createFakeTransport(['{"type":"sponsorship"}']);
    const usage = createFakeUsageStore();
    const client = createGuardedLlmClient({ transport, usage, settings: createFakeSettings() });
    expect(await client.completeJson(req)).toEqual({ type: "sponsorship" });
    expect(usage.records).toHaveLength(1);
    expect(usage.records[0]).toMatchObject({ model: "claude-haiku-5-5", ok: true, inputTokens: 100 });
    expect(usage.records[0]?.costUsd).toBeCloseTo((100 * 0.1 + 20 * 0.5) / 1e6, 12);
  });

  it("blocks at and above the monthly cap", async () => {
    for (const spent of [10, 12]) {
      const { transport, calls } = createFakeTransport(['{"type":"x"}']);
      const client = createGuardedLlmClient({
        transport,
        usage: createFakeUsageStore(spent),
        settings: createFakeSettings({ "llm.monthly_cap_usd": 10 }),
      });
      await expect(client.completeJson(req)).rejects.toMatchObject({ code: "LLM_BUDGET_EXHAUSTED" });
      expect(calls).toHaveLength(0);
    }
  });

  it("blocks when llm.paused is true", async () => {
    const { transport, calls } = createFakeTransport(['{"type":"x"}']);
    const client = createGuardedLlmClient({
      transport,
      usage: createFakeUsageStore(),
      settings: createFakeSettings({ "llm.paused": true }),
    });
    await expect(client.completeJson(req)).rejects.toMatchObject({ code: "LLM_PAUSED" });
    expect(calls).toHaveLength(0);
  });

  it("retries invalid JSON once, then fails, recording both attempts", async () => {
    const { transport, calls } = createFakeTransport(["not json", '{"wrong":1}']);
    const usage = createFakeUsageStore();
    const client = createGuardedLlmClient({ transport, usage, settings: createFakeSettings() });
    await expect(client.completeJson(req)).rejects.toMatchObject({ code: "LLM_FAILED" });
    expect(calls).toHaveLength(2);
    expect(usage.records.map((r) => r.ok)).toEqual([false, false]);
  });

  it("succeeds on the retry and accepts fenced JSON", async () => {
    const { transport } = createFakeTransport(["oops", '```json\n{"type":"degree"}\n```']);
    const client = createGuardedLlmClient({
      transport,
      usage: createFakeUsageStore(),
      settings: createFakeSettings(),
    });
    expect(await client.completeJson(req)).toEqual({ type: "degree" });
  });

  it("records a failed provider call", async () => {
    const { transport } = createFakeTransport([new Error("network down")]);
    const usage = createFakeUsageStore();
    const client = createGuardedLlmClient({ transport, usage, settings: createFakeSettings() });
    await expect(client.completeJson(req)).rejects.toMatchObject({ code: "LLM_FAILED" });
    expect(usage.records).toEqual([expect.objectContaining({ ok: false, costUsd: 0 })]);
  });

  it("refuses to start with an unpriced model", () => {
    expect(() =>
      createGuardedLlmClient({
        transport: createFakeTransport([]).transport,
        usage: createFakeUsageStore(),
        settings: createFakeSettings(),
        models: { small: "mystery-model", large: "claude-sonnet-5-5" },
      }),
    ).toThrow(/No price/);
  });

  it("applies Haiku's long-context price above 100k input tokens", () => {
    const haiku = DEFAULT_PRICES["claude-haiku-5-5"] as NonNullable<(typeof DEFAULT_PRICES)[string]>;
    expect(costUsd(haiku, 100_000, 0)).toBeCloseTo(0.01, 10);
    expect(costUsd(haiku, 200_000, 0)).toBeCloseTo(0.1, 10);
  });
});

describe("blob stores", () => {
  it("fake store round-trips and gunzips transparently", async () => {
    const store = createFakeBlobStore();
    await store.put("raw/greenhouse/kong/2026-12-17/jobs.json.gz", '{"jobs":[]}', { gzip: true });
    const got = await store.get("raw/greenhouse/kong/2026-12-17/jobs.json.gz");
    expect(new TextDecoder().decode(got as Uint8Array)).toBe('{"jobs":[]}');
    expect(await store.get("missing")).toBeNull();
  });

  it("R2 binding adapter stores gzip with content-encoding and reads it back", async () => {
    const objects = new Map<string, { bytes: Uint8Array; meta: unknown }>();
    const bucket: R2BucketLike = {
      async put(k, v, o) {
        objects.set(k, { bytes: v as Uint8Array, meta: o?.httpMetadata });
        return null;
      },
      async get(k) {
        const o = objects.get(k);
        return o ? { arrayBuffer: async () => o.bytes.slice().buffer as ArrayBuffer } : null;
      },
      async delete(k) {
        objects.delete(k);
      },
      async head() {
        return null;
      },
    };
    const store = createR2BindingBlobStore(bucket);
    await store.put("k", "hello", { gzip: true });
    expect(objects.get("k")?.meta).toMatchObject({ contentEncoding: "gzip" });
    expect(new TextDecoder().decode((await store.get("k")) as Uint8Array)).toBe("hello");
    await store.delete("k");
    expect(await store.get("k")).toBeNull();
  });
});

describe("logger", () => {
  it("writes one JSON line with context and respects the level", () => {
    const lines: string[] = [];
    const log = createLogger({ level: "info", write: (l) => lines.push(l) }).child({ job: "crawl" });
    log.debug("hidden");
    log.info("board fetched", { company: "kong", err: new Error("boom") });
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] as string);
    expect(parsed).toMatchObject({ level: "info", msg: "board fetched", job: "crawl", company: "kong" });
    expect(parsed.err.message).toBe("boom");
  });
});
