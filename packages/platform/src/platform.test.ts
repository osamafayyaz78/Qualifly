import { AppError, isAppError } from "@qualifly/core";
import { createNodeDb, eq, llmUsage } from "@qualifly/db";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  anthropicRequestBody,
  costUsd,
  createAnthropicTransport,
  createCrypto,
  createDbSettings,
  createDbUsageStore,
  createFakeBlobStore,
  createFakeSettings,
  createFakeTransport,
  createFakeUsageStore,
  createGuardedLlmClient,
  createLogger,
  createR2BindingBlobStore,
  createS3BlobStore,
  DEFAULT_PRICES,
  EnvParts,
  gunzip,
  isProviderAccountError,
  isTransportFailure,
  loadEnv,
  PROVIDER_MAX_RETRIES,
  type R2BucketLike,
  readAnthropicResponse,
  SETTING_DEFAULTS,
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

  it("rejects bad keys and duplicate versions at construction, synchronously", () => {
    expect(() => createCrypto({ current, previous: [{ version: 2, keyBase64: key(1) }] })).toThrow(
      /share version/,
    );
    expect(() => createCrypto({ current: { version: 1, keyBase64: btoa("short") } })).toThrow(/32 bytes/);
    expect(() => createCrypto({ current: { version: 1, keyBase64: "not base64!!" } })).toThrow(/base64/);
    expect(() => createCrypto({ current: { version: 0, keyBase64: key(1) } })).toThrow(/positive integer/);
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

  it("falls back to defaults for missing rows and wrong types, and logs the wrong type", async () => {
    const fakeDb = {
      select: () => ({
        from: () => ({ where: async () => [{ key: "llm.monthly_cap_usd", value: "25" }] }),
      }),
    } as never;
    const lines: string[] = [];
    const s = createDbSettings(fakeDb, { log: createLogger({ write: (l) => lines.push(l) }) });
    expect(await s.get("llm.monthly_cap_usd")).toBe(8); // D36 default
    expect(await s.get("llm.paused")).toBe(false);
    expect(await s.get("llm.confidence_threshold")).toBe(0.55);
    expect(lines.join("")).toContain("llm.monthly_cap_usd");
  });

  it("treats a mistyped llm.paused as paused (fail safe)", async () => {
    for (const value of ["true", "false", 1, null]) {
      const fakeDb = {
        select: () => ({ from: () => ({ where: async () => [{ key: "llm.paused", value }] }) }),
      } as never;
      expect(await createDbSettings(fakeDb).get("llm.paused")).toBe(true);
    }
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

  it("marks transport failures with the provider status, and recognises account errors", async () => {
    const fail = async (err: Error) => {
      const { transport } = createFakeTransport([err]);
      const client = createGuardedLlmClient({
        transport,
        usage: createFakeUsageStore(),
        settings: createFakeSettings(),
      });
      return client.completeJson(req).catch((e) => e);
    };
    const auth = await fail(Object.assign(new Error("invalid x-api-key"), { status: 401 }));
    expect(auth).toMatchObject({ code: "LLM_FAILED", details: { transport: true, status: 401 } });
    expect(isProviderAccountError(auth)).toBe(true);
    expect(isProviderAccountError(await fail(Object.assign(new Error("forbidden"), { status: 403 })))).toBe(
      true,
    );
    const credit = await fail(
      Object.assign(new Error("Your credit balance is too low to access the Anthropic API"), { status: 400 }),
    );
    expect(isProviderAccountError(credit)).toBe(true);
    expect(
      isProviderAccountError(await fail(Object.assign(new Error("billing issue"), { status: 402 }))),
    ).toBe(true);
    const overloaded = await fail(Object.assign(new Error("overloaded"), { status: 529 }));
    expect(isProviderAccountError(overloaded)).toBe(false);
    expect(isTransportFailure(overloaded)).toBe(true);
    expect(isProviderAccountError(await fail(Object.assign(new Error("bad request"), { status: 400 })))).toBe(
      false,
    );
    expect(isTransportFailure(await fail(new Error("socket hang up")))).toBe(true);

    const { transport } = createFakeTransport(["nope", "still nope"]);
    const client = createGuardedLlmClient({
      transport,
      usage: createFakeUsageStore(),
      settings: createFakeSettings(),
    });
    const invalid = await client.completeJson(req).catch((e) => e);
    expect(isTransportFailure(invalid)).toBe(false);
    expect(isProviderAccountError(invalid)).toBe(false);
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

  it("sends a cached system block when asked, and records and prices cache tokens", async () => {
    const { transport, calls } = createFakeTransport(['{"type":"sponsorship"}'], {
      input: 50,
      output: 20,
      cacheWrite: 1000,
      cacheRead: 0,
    });
    const usage = createFakeUsageStore();
    const client = createGuardedLlmClient({ transport, usage, settings: createFakeSettings() });
    const res = await client.completeJsonWithMeta({ ...req, cacheSystem: true });
    expect(res).toEqual({ value: { type: "sponsorship" }, model: "claude-haiku-5-5" });
    expect(calls[0]).toMatchObject({ cacheSystem: true, model: "claude-haiku-5-5" });
    expect(usage.records[0]).toMatchObject({ cacheWriteTokens: 1000, cacheReadTokens: 0, ok: true });
    expect(usage.records[0]?.costUsd).toBeCloseTo((50 * 0.1 + 20 * 0.5 + 1000 * 0.125) / 1e6, 12);
  });

  it("does not ask for caching unless the request does", async () => {
    const { transport, calls } = createFakeTransport(['{"type":"x"}']);
    const client = createGuardedLlmClient({
      transport,
      usage: createFakeUsageStore(),
      settings: createFakeSettings(),
    });
    await client.completeJson(req);
    expect(calls[0]).toMatchObject({ cacheSystem: false });
  });

  it("builds the Messages API body with cache_control on the system block", () => {
    expect(
      anthropicRequestBody({
        model: "claude-haiku-5-5",
        system: "S",
        prompt: "P",
        maxOutputTokens: 600,
        cacheSystem: true,
      }),
    ).toEqual({
      model: "claude-haiku-5-5",
      max_tokens: 600,
      system: [{ type: "text", text: "S", cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: "P" }],
    });
    // No temperature: the 5.5 models reject it ("temperature: Extra inputs are not permitted").
    expect(
      anthropicRequestBody({ model: "m", system: "S", prompt: "P", maxOutputTokens: 10 }),
    ).not.toHaveProperty("temperature");
    expect(anthropicRequestBody({ model: "m", system: "S", prompt: "P", maxOutputTokens: 10 })).toEqual({
      model: "m",
      max_tokens: 10,
      system: "S",
      messages: [{ role: "user", content: "P" }],
    });
  });

  it("reads cache tokens and the model id from a Messages API response", () => {
    const res = {
      model: "claude-haiku-5-5-20261201",
      content: [
        { type: "text", text: "{" },
        { type: "text", text: "}" },
      ],
      usage: {
        input_tokens: 12,
        output_tokens: 3,
        cache_creation_input_tokens: 700,
        cache_read_input_tokens: null,
      },
    } as unknown as Parameters<typeof readAnthropicResponse>[0];
    expect(readAnthropicResponse(res)).toEqual({
      text: "{}",
      inputTokens: 12,
      outputTokens: 3,
      cacheWriteTokens: 700,
      cacheReadTokens: 0,
      model: "claude-haiku-5-5-20261201",
    });
  });

  it("prices cache tokens per model, with the long-context threshold on the whole prompt", () => {
    const haiku = DEFAULT_PRICES["claude-haiku-5-5"] as NonNullable<(typeof DEFAULT_PRICES)[string]>;
    const sonnet = DEFAULT_PRICES["claude-sonnet-5-5"] as NonNullable<(typeof DEFAULT_PRICES)[string]>;
    expect(
      costUsd(haiku, { input: 10_000, output: 10_000, cacheWrite: 10_000, cacheRead: 10_000 }),
    ).toBeCloseTo((0.1 + 0.5 + 0.125 + 0.01) / 100, 10);
    expect(costUsd(sonnet, { input: 0, output: 0, cacheWrite: 1e6, cacheRead: 1e6 })).toBeCloseTo(2.6, 10);
    // 60k input + 50k cache read = 110k prompt tokens: every kind at the long-context price.
    expect(costUsd(haiku, { input: 60_000, output: 1000, cacheWrite: 0, cacheRead: 50_000 })).toBeCloseTo(
      (60_000 * 0.5 + 1000 * 2.5 + 50_000 * 0.05) / 1e6,
      12,
    );
    // Exactly at the threshold: still the normal price.
    expect(costUsd(haiku, { input: 50_000, output: 0, cacheWrite: 50_000, cacheRead: 0 })).toBeCloseTo(
      (50_000 * 0.1 + 50_000 * 0.125) / 1e6,
      12,
    );
    const opus = DEFAULT_PRICES["claude-opus-5-5"] as NonNullable<(typeof DEFAULT_PRICES)[string]>;
    expect(opus.cacheWrite).toBeCloseTo(opus.input * 1.25, 10);
    expect(opus.cacheRead).toBeCloseTo(opus.input * 0.1, 10);
  });

  it("has defaults for the Spec 02 settings", () => {
    expect(SETTING_DEFAULTS["llm.concurrency"]).toBe(8);
    expect(SETTING_DEFAULTS["normalize.max_minutes"]).toBe(45);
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

describe("blob store failures become UPSTREAM_FAILED (Spec 00 §8)", () => {
  const expectUpstream = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(isAppError(err) && err.code === "UPSTREAM_FAILED" && err.httpStatus === 502).toBe(true);
  };

  it("R2 binding errors", async () => {
    const failing = {
      put: async () => Promise.reject(new Error("binding down")),
      get: async () => Promise.reject(new Error("binding down")),
      delete: async () => Promise.reject(new Error("binding down")),
      head: async () => null,
    } satisfies R2BucketLike;
    const store = createR2BindingBlobStore(failing);
    await expectUpstream(store.put("k", "v"));
    await expectUpstream(store.get("k"));
    await expectUpstream(store.delete("k"));
  });
});

describe("S3 blob store (used by the jobs)", () => {
  const opts = { accountId: "acct", accessKeyId: "AKID", secretAccessKey: "SECRET", bucket: "qualifly-raw" };

  it("signs requests to the R2 endpoint and stores gzip with content-encoding", async () => {
    const seen: Request[] = [];
    const objects = new Map<string, Uint8Array>();
    const fetchImpl = (async (input: Request) => {
      seen.push(input.clone());
      const path = new URL(input.url).pathname;
      if (input.method === "PUT") {
        objects.set(path, new Uint8Array(await input.arrayBuffer()));
        return new Response(null, { status: 200 });
      }
      const body = objects.get(path);
      return body ? new Response(body as BodyInit) : new Response("missing", { status: 404 });
    }) as typeof fetch;
    const store = createS3BlobStore({ ...opts, fetchImpl });

    await store.put("raw/greenhouse/acme/2026-12-17/jobs.json.gz", '{"jobs":[]}', { gzip: true });
    const put = seen[0] as Request;
    expect(put.url).toBe(
      "https://acct.r2.cloudflarestorage.com/qualifly-raw/raw/greenhouse/acme/2026-12-17/jobs.json.gz",
    );
    expect(put.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\//);
    expect(put.headers.get("content-encoding")).toBe("gzip");
    const stored = objects.values().next().value as Uint8Array;
    expect(new TextDecoder().decode(await gunzip(stored))).toBe('{"jobs":[]}');

    const back = await store.get("raw/greenhouse/acme/2026-12-17/jobs.json.gz");
    expect(new TextDecoder().decode(back as Uint8Array)).toBe('{"jobs":[]}');
    expect(await store.get("nope")).toBeNull();
  });

  it("maps HTTP and network failures to UPSTREAM_FAILED", async () => {
    const status500 = createS3BlobStore({
      ...opts,
      fetchImpl: (async () => new Response("x", { status: 500 })) as typeof fetch,
    });
    const offline = createS3BlobStore({
      ...opts,
      fetchImpl: (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch,
    });
    // Start each call only when it is awaited: creating them all up front lets a rejection fire
    // before its handler is attached, which Vitest reports as an unhandled error (flaky in CI).
    const calls = [
      () => status500.put("k", "v"),
      () => status500.get("k"),
      () => offline.put("k", "v"),
      () => offline.get("k"),
      () => offline.delete("k"),
    ];
    for (const call of calls) {
      const err = await call().then(
        () => null,
        (e: unknown) => e,
      );
      expect(isAppError(err) && err.code === "UPSTREAM_FAILED").toBe(true);
    }
  });
});

const dbUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!dbUrl)("usage store against Postgres (TEST_DATABASE_URL, migrated)", () => {
  const conn = dbUrl ? createNodeDb(dbUrl) : undefined;
  afterAll(async () => conn?.close());

  it("sums only this UTC month's spend, from numeric to number", async () => {
    const db = (conn as NonNullable<typeof conn>).db;
    const store = createDbUsageStore(db);
    const now = new Date();
    const before = await store.monthToDateCostUsd(now);

    // Last month (one second before the UTC month started): must not count.
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    await db.insert(llmUsage).values({
      id: crypto.randomUUID(),
      at: new Date(monthStart - 1000),
      purpose: "test",
      model: "claude-haiku-5-5",
      inputTokens: 1,
      outputTokens: 1,
      costUsd: "5.000000",
      ok: true,
    });
    const base = { purpose: "test", model: "claude-haiku-5-5", inputTokens: 10, outputTokens: 5 };
    await store.record({ ...base, costUsd: 0.123456, ok: true });
    await store.record({ ...base, costUsd: 0.000001, ok: false, cacheWriteTokens: 900, cacheReadTokens: 40 });
    const cached = await db.select().from(llmUsage).where(eq(llmUsage.cacheWriteTokens, 900));
    expect(cached[0]).toMatchObject({ cacheWriteTokens: 900, cacheReadTokens: 40 });

    const after = await store.monthToDateCostUsd(now);
    expect(typeof after).toBe("number");
    expect(after - before).toBeCloseTo(0.123457, 6);
  });
});

describe("provider rate limits (D46)", () => {
  const reply = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [{ type: "text", text: "{}" }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  const server = (failures: number) => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return calls <= failures
        ? new Response(
            JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow" } }),
            {
              status: 429,
              headers: { "content-type": "application/json", "retry-after-ms": "1" },
            },
          )
        : new Response(JSON.stringify(reply), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls: () => calls };
  };
  const req = { model: "claude-haiku-5-5", system: "S", prompt: "P", maxOutputTokens: 10 };

  it("waits and retries a 429 well past the SDK's default of 2 retries", async () => {
    const s = server(6);
    const res = await createAnthropicTransport("test-key", { fetch: s.fetchImpl }).complete(req);
    expect(res.text).toBe("{}");
    expect(s.calls()).toBe(7);
  });

  it("gives up after the last retry, so a lasting limit still stops the run", async () => {
    const s = server(100);
    await expect(
      createAnthropicTransport("test-key", { fetch: s.fetchImpl }).complete(req),
    ).rejects.toMatchObject({ status: 429 });
    expect(s.calls()).toBe(PROVIDER_MAX_RETRIES + 1);
  });
});
