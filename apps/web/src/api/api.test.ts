import { type ApiErrorBody, AppError } from "@qualifly/core";
import { createNodeDb, type Db } from "@qualifly/db";
import { createFakeBlobStore, createLogger } from "@qualifly/platform";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { type AppEnv, createApi } from "./app";
import type { ApiDeps } from "./types";

const silent = createLogger({ write: () => {} });

/** A Db whose every query fails, to exercise the degraded path. */
const brokenDb = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("db down");
    },
  },
) as unknown as Db;

const deps = (over: Partial<ApiDeps> = {}): ApiDeps => ({
  db: brokenDb,
  blobs: createFakeBlobStore(),
  pingStorage: async () => {},
  version: "test",
  ...over,
});

describe("GET /api/health", () => {
  it("reports degraded with 503 when the database is down", async () => {
    const res = await createApi(() => deps(), { log: silent }).request("/api/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      status: "degraded",
      db: "error",
      storage: "ok",
      version: "test",
    });
  });

  it("reports storage errors", async () => {
    const api = createApi(() => deps({ pingStorage: async () => Promise.reject(new Error("r2 down")) }), {
      log: silent,
    });
    expect(await (await api.request("/api/health")).json()).toMatchObject({ storage: "error" });
  });

  const url = process.env.TEST_DATABASE_URL;
  describe.skipIf(!url)("with a real database", () => {
    const conn = url ? createNodeDb(url) : undefined;
    afterAll(async () => conn?.close());

    it("returns ok, the version and lastCrawlAt", async () => {
      const api = createApi(() => deps({ db: (conn as NonNullable<typeof conn>).db }), { log: silent });
      const res = await api.request("/api/health");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ status: "ok", db: "ok", storage: "ok", version: "test" });
      expect(body).toHaveProperty("lastCrawlAt");
    });
  });
});

describe("error handling", () => {
  const withRoute = (handler: () => never) => {
    const api = createApi(() => deps(), { log: silent });
    const extra = new Hono<AppEnv>().get("/", () => handler());
    api.route("/boom", extra);
    return api;
  };

  it("maps AppError to its status and the standard body", async () => {
    const res = await withRoute(() => {
      throw new AppError("POSTING_NOT_FOUND", "No such posting", 404);
    }).request("/api/boom");
    expect(res.status).toBe(404);
    const body = (await res.json()) as ApiErrorBody;
    expect(body.error).toMatchObject({ code: "POSTING_NOT_FOUND", message: "No such posting" });
    expect(body.error.requestId).toBeTruthy();
  });

  it("hides details of unexpected errors behind INTERNAL / 500", async () => {
    const res = await withRoute(() => {
      throw new Error("secret stack details");
    }).request("/api/boom");
    expect(res.status).toBe(500);
    const body = (await res.json()) as ApiErrorBody;
    expect(body.error.code).toBe("INTERNAL");
    expect(JSON.stringify(body)).not.toContain("secret stack details");
  });

  it("returns NOT_FOUND for unknown API routes", async () => {
    const res = await createApi(() => deps(), { log: silent }).request("/api/nope");
    expect(res.status).toBe(404);
    expect(((await res.json()) as ApiErrorBody).error.code).toBe("NOT_FOUND");
  });

  it("echoes the Cloudflare ray id as the request id", async () => {
    const res = await createApi(() => deps(), { log: silent }).request("/api/health", {
      headers: { "cf-ray": "ray-123" },
    });
    expect(res.headers.get("x-request-id")).toBe("ray-123");
  });
});
