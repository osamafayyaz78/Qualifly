/**
 * Merges recordings from another checkout (e.g. eval-recordings/<pr-branch>) into recorded/ (D42): a missing file is
 * copied, an existing one gains only the calls it lacks (mergeCalls), and PASSED files are left alone.
 *
 *   pnpm --filter @qualifly/evals exec tsx scripts/merge-recordings.ts <source recorded/ dir>
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_RECORDED_DIR, mergeCalls, readRecording, writeRecording } from "../src/recording";

const source = process.argv[2];
if (!source || !existsSync(source)) {
  console.error("Usage: merge-recordings.ts <source recorded/ dir>");
  process.exit(2);
}
let copied = 0;
let merged = 0;
for (const version of readdirSync(source)) {
  const dir = join(source, version);
  if (!statSync(dir).isDirectory()) continue;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const incoming = readRecording(join(dir, file));
    if (!incoming) continue;
    const target = join(DEFAULT_RECORDED_DIR, version, file);
    const current = readRecording(target);
    if (!current) {
      writeRecording(target, incoming);
      copied++;
      continue;
    }
    const calls = mergeCalls(
      current,
      incoming.calls.filter((c) => c.error === null),
    );
    if (JSON.stringify(calls) !== JSON.stringify(current.calls)) {
      writeRecording(target, { ...current, calls });
      merged++;
    }
  }
}
console.log(`Recordings: ${copied} copied, ${merged} merged.`);
