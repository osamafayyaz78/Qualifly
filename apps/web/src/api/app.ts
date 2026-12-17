import { type ApiErrorBody, isAppError } from "@qualifly/core";
import { createLogger, type Logger } from "@qualifly/platform";
import { Hono } from "hono";
import { registerRoutes } from "./routes";
import type { ApiDeps } from "./types";

export type AppEnv = { Variables: { requestId: string; log: Logger; deps: ApiDeps } };

/**
 * The single Hono app behind /api/* (Spec 00 §5.8). Dependencies are injected so tests run with fakes.
 */
export function createApi(getDeps: () => ApiDeps, opts: { log?: Logger } = {}) {
  const baseLog = opts.log ?? createLogger({ base: { app: "web" } });
  const app = new Hono<AppEnv>().basePath("/api");

  app.use("*", async (c, next) => {
    const requestId = c.req.header("cf-ray") ?? crypto.randomUUID();
    const log = baseLog.child({ requestId, method: c.req.method, path: c.req.path });
    c.set("requestId", requestId);
    c.set("log", log);
    c.set("deps", getDeps());
    const started = Date.now();
    await next();
    c.header("x-request-id", requestId);
    log.info("request", { status: c.res.status, ms: Date.now() - started });
  });

  app.onError((err, c) => {
    const requestId = c.get("requestId") ?? "unknown";
    if (isAppError(err)) {
      // 5xx messages can carry internal details (provider errors, config, spend): log them, don't send them.
      const internal = err.httpStatus >= 500;
      if (internal) c.get("log")?.error("server error", { code: err.code, err });
      const message = internal ? "Something went wrong" : err.message;
      const body: ApiErrorBody = { error: { code: err.code, message, requestId } };
      return c.json(body, err.httpStatus as 400);
    }
    c.get("log")?.error("unhandled error", { err });
    const body: ApiErrorBody = { error: { code: "INTERNAL", message: "Something went wrong", requestId } };
    return c.json(body, 500);
  });

  app.notFound((c) => {
    const body: ApiErrorBody = {
      error: { code: "NOT_FOUND", message: "No such API route", requestId: c.get("requestId") ?? "unknown" },
    };
    return c.json(body, 404);
  });

  registerRoutes(app);
  return app;
}

export type Api = ReturnType<typeof createApi>;
