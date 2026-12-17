import { sql } from "@qualifly/db";
import type { Command } from "../context";

/**
 * Checks that the database, settings and R2 are reachable from GitHub Actions (Spec 00 §5.9).
 * Throws on the first failure, so the job run is recorded as failed and the process exits 1.
 */
export const healthcheck: Command = async ({ db, blobs, settings, jobRunId }) => {
  await db.execute(sql`select 1`);
  const cap = await settings.get("llm.monthly_cap_usd");

  const key = `healthcheck/${jobRunId}.txt`;
  const payload = `ok ${new Date().toISOString()}`;
  await blobs.put(key, payload, { contentType: "text/plain" });
  const back = await blobs.get(key);
  await blobs.delete(key);
  if (!back || new TextDecoder().decode(back) !== payload)
    throw new Error("R2 round trip returned different data");

  return { database: "ok", storage: "ok", llmMonthlyCapUsd: cap };
};
