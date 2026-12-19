import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTRACT_BOARDS, runContractCheck } from "../src/contract-check";
import { fixture, routedFetch, testHttp } from "./helpers";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
/** §9: only these may import Node-only modules, so Spec 06 can run crawlBoard on a Worker. */
const NODE_ALLOWED = new Set(["contract-check.ts", "seed.ts"]);
const NODE_BUILTINS =
  /from\s+["'](node:[^"']+|fs|fs\/promises|path|os|url|child_process|crypto|stream|zlib|http|https|net|util|buffer|process)["']/;

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

describe("portability", () => {
  it("imports no Node-only module outside contract-check.ts and seed.ts", () => {
    const offenders = walk(SRC)
      .filter((p) => p.endsWith(".ts") && !NODE_ALLOWED.has(p.slice(SRC.length + 1)))
      .filter((p) => NODE_BUILTINS.test(readFileSync(p, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("index.ts does not re-export the contract check (it imports node:url)", () => {
    expect(readFileSync(join(SRC, "index.ts"), "utf8")).not.toMatch(/from\s+"\.\/contract-check"/);
  });
});

describe("contract check", () => {
  const routes = {
    "boards-api.greenhouse.io/v1/boards/pulumicorporation/jobs": fixture(
      "greenhouse-board-pulumicorporation.json",
    ),
    "boards-api.greenhouse.io/v1/boards/pulumicorporation/jobs/8037733003": fixture(
      "greenhouse-job-8037733003-questions.json",
    ),
    "api.lever.co/v0/postings/metabase": fixture("lever-board-arvor-insurance.json"),
    "api.ashbyhq.com/posting-api/job-board/zapier": '{"jobs":[],"apiVersion":"1"}',
    "apply.workable.com/api/v1/widget/accounts/awesomemotive": fixture("workable-board-awesomemotive.json"),
  };

  it("checks one board per ATS plus one Greenhouse question form, and passes an empty board", async () => {
    expect(CONTRACT_BOARDS.map((b) => `${b.ats}:${b.slug}`)).toEqual([
      "greenhouse:pulumicorporation",
      "lever:metabase",
      "ashby:zapier",
      "workable:awesomemotive",
    ]);
    const results = await runContractCheck(testHttp(routedFetch(routes)));
    expect(results.map((r) => [r.check, r.ok])).toEqual([
      ["greenhouse:pulumicorporation", true],
      ["greenhouse:pulumicorporation questions (job 8037733003)", true],
      ["lever:metabase", true],
      ["ashby:zapier", true],
      ["workable:awesomemotive", true],
    ]);
  });

  it("fails a board whose response no longer matches the schema", async () => {
    const results = await runContractCheck(
      testHttp(routedFetch({ ...routes, "api.ashbyhq.com/posting-api/job-board/zapier": '{"postings":[]}' })),
    );
    const ashby = results.find((r) => r.check === "ashby:zapier");
    expect(ashby?.ok).toBe(false);
    expect(ashby?.detail).toMatch(/unexpected response shape/);
  });
});
