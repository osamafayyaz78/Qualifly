import { env } from "cloudflare:workers";
import { createWorkerDb } from "@qualifly/db";
import { createR2BindingBlobStore, EnvParts, loadEnv, type R2BucketLike } from "@qualifly/platform";
import { z } from "zod";
import { createApi } from "./app";
import type { ApiDeps } from "./types";

const WebEnv = z.object({
  DATABASE_URL: EnvParts.databaseUrl,
  APP_VERSION: z.string().default("dev"),
});

let deps: ApiDeps | undefined;

/** Built once per Worker isolate; env is validated on first use and fails loudly if misconfigured. */
function getDeps(): ApiDeps {
  if (deps) return deps;
  const raw = env as unknown as Record<string, unknown> & { RAW_SNAPSHOTS: R2BucketLike };
  const parsed = loadEnv(WebEnv, raw);
  const bucket = raw.RAW_SNAPSHOTS;
  deps = {
    db: createWorkerDb(parsed.DATABASE_URL),
    blobs: createR2BindingBlobStore(bucket),
    pingStorage: async () => {
      await bucket.head("healthcheck");
    },
    version: parsed.APP_VERSION,
  };
  return deps;
}

export const api = createApi(getDeps);
