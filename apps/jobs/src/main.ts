/**
 * Jobs CLI for GitHub Actions: pnpm --filter @qualifly/jobs start <command> [args]
 */
import { createNodeDb } from "@qualifly/db";
import { createDbSettings, createLogger, createS3BlobStore, loadEnv } from "@qualifly/platform";
import { commands } from "./commands";
import { JobsEnv } from "./context";
import { runJob } from "./run-job";

async function main(): Promise<number> {
  const [name, ...args] = process.argv.slice(2);
  const command = name ? commands[name] : undefined;
  if (!name || !command) {
    console.error(`Usage: jobs <command> [args]\nCommands: ${Object.keys(commands).join(", ")}`);
    return 2;
  }

  const env = loadEnv(JobsEnv, process.env);
  const log = createLogger({ level: env.LOG_LEVEL, base: { app: "jobs" } });
  const { db, close } = createNodeDb(env.DATABASE_URL);
  try {
    const result = await runJob(
      name,
      command,
      {
        db,
        log,
        env,
        // Jobs read settings once at start.
        settings: createDbSettings(db, { ttlMs: Number.POSITIVE_INFINITY, log }),
        blobs: createS3BlobStore({
          accountId: env.R2_ACCOUNT_ID,
          accessKeyId: env.R2_ACCESS_KEY_ID,
          secretAccessKey: env.R2_SECRET_ACCESS_KEY,
          bucket: env.R2_BUCKET,
        }),
      },
      args,
    );
    return result.ok ? 0 : 1;
  } finally {
    await close();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
