#!/usr/bin/env node
/**
 * Spec 00 §6.3: migrations must apply in order. Drizzle only applies files newer than the newest one already
 * applied, so a branch must not add a migration dated at or before the newest migration on main.
 *
 * Checks, against origin/main:
 *  1. main's migrations are an unchanged prefix of this branch's journal (none edited, removed or reordered);
 *  2. every migration this branch adds is newer than the newest one on main.
 * Fix a failure by rebasing on main and regenerating the migration (pnpm db:generate).
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const JOURNAL = "packages/db/migrations/meta/_journal.json";
const base = process.env.MIGRATION_BASE_REF ?? "origin/main";

let mainJournal;
try {
  mainJournal = JSON.parse(execSync(`git show ${base}:${JOURNAL}`, { encoding: "utf8", stdio: "pipe" }));
} catch {
  console.log(`No migration journal on ${base}; nothing to compare.`);
  process.exit(0);
}
const branchJournal = JSON.parse(readFileSync(JOURNAL, "utf8"));
const mainEntries = mainJournal.entries;
const branchEntries = branchJournal.entries;
const problems = [];

mainEntries.forEach((m, i) => {
  const b = branchEntries[i];
  if (!b || b.tag !== m.tag || b.when !== m.when) {
    problems.push(
      `main's migration ${m.tag} is missing, renamed or reordered on this branch (position ${i}).`,
    );
    return;
  }
  const sql = (ref) =>
    execSync(`git show ${ref}:packages/db/migrations/${m.tag}.sql`, { encoding: "utf8", stdio: "pipe" });
  if (sql(base) !== readFileSync(`packages/db/migrations/${m.tag}.sql`, "utf8")) {
    problems.push(`main's migration ${m.tag}.sql was edited. Add a new migration instead.`);
  }
});

const newestOnMain = Math.max(0, ...mainEntries.map((e) => e.when));
let previous = newestOnMain;
for (const e of branchEntries.slice(mainEntries.length)) {
  if (e.when <= previous) {
    problems.push(
      `${e.tag} is dated ${new Date(e.when).toISOString()}, not after ${new Date(previous).toISOString()}. ` +
        "Rebase on main and regenerate it so it is newer than every migration already merged.",
    );
  }
  previous = Math.max(previous, e.when);
}

if (problems.length > 0) {
  console.error(`Migration order check failed against ${base}:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(
  `Migration order check passed: ${branchEntries.length - mainEntries.length} new migration(s) after ${mainEntries.length} on ${base}.`,
);
