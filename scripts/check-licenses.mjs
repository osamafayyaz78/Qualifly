#!/usr/bin/env node
/**
 * Licence check (Spec 00 decision 15, see §14 for the rule as implemented):
 *  - Every dependency a package.json lists directly must use a permissive licence (ALLOWED).
 *  - No package anywhere in the tree may be strong copyleft (GPL/AGPL; LGPL/MPL in build tools are fine).
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ALLOWED = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  // public-domain style and permissive equivalents
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
]);
// "A OR B": any allowed part is enough. "A AND B": every part must be allowed.
const isAllowed = (lic) =>
  lic
    .replace(/[()]/g, " ")
    .split(/\s+OR\s+/)
    .some((alt) =>
      alt
        .split(/\s+AND\s+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .every((l) => ALLOWED.has(l)),
    );
const isStrongCopyleft = (lic) => /(^|[^L])\bGPL\b|AGPL/.test(lic) && !/\bOR\b/.test(lic);

const tree = JSON.parse(
  execSync("pnpm licenses list --json", { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
);
const licenceOf = new Map();
for (const [lic, pkgs] of Object.entries(tree)) for (const p of pkgs) licenceOf.set(p.name, lic);

const workspace = [
  "package.json",
  ...execSync("pnpm -r exec pwd", { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((d) => join(d, "package.json")),
];
const problems = [];
const direct = new Set();
for (const file of new Set(workspace)) {
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (String(range).startsWith("workspace:")) continue;
    direct.add(name);
    const lic = licenceOf.get(name) ?? "UNKNOWN";
    if (!isAllowed(lic)) problems.push(`${pkg.name}: direct dependency ${name} has licence "${lic}"`);
  }
}
for (const [name, lic] of licenceOf)
  if (isStrongCopyleft(lic)) problems.push(`${name} (indirect) has strong copyleft licence "${lic}"`);

if (problems.length) {
  console.error(`Licence check failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`Licence check passed: ${direct.size} direct dependencies, ${licenceOf.size} packages in total.`);
