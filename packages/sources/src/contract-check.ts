/**
 * Weekly live contract check (Spec 01 §11.3, Q18): reads one known board per ATS through the real connectors
 * and fails if any response no longer matches the schemas. No database, no R2, no secrets except
 * CRAWLER_CONTACT. An empty board passes as long as the envelope matches.
 *
 *   pnpm --filter @qualifly/sources contract-check
 */
import { pathToFileURL } from "node:url";
import type { ATS } from "@qualifly/core";
import { CONNECTORS } from "./connectors";
import { buildUserAgent, createHttpClient, type HttpClient } from "./http";

export const CONTRACT_BOARDS: readonly { ats: ATS; slug: string }[] = [
  { ats: "greenhouse", slug: "pulumicorporation" },
  { ats: "lever", slug: "metabase" },
  { ats: "ashby", slug: "zapier" },
  { ats: "workable", slug: "awesomemotive" },
];

export interface ContractResult {
  check: string;
  ok: boolean;
  detail: string;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

export async function runContractCheck(http: HttpClient): Promise<ContractResult[]> {
  const results: ContractResult[] = [];
  for (const { ats, slug } of CONTRACT_BOARDS) {
    const connector = CONNECTORS[ats];
    try {
      const board = await connector.fetchBoard(slug, http);
      const total = board.jobs.length + board.invalidJobs;
      // Loose schemas mean a renamed field shows up as "every job invalid", not as a schema error.
      // Same rule as a board failure (§7.6): more than half invalid fails the check.
      const mostlyInvalid = total > 0 && board.invalidJobs * 2 > total;
      const noDescriptions = board.jobs.length > 0 && board.jobs.every((j) => j.descriptionText === null);
      results.push({
        check: `${ats}:${slug}`,
        ok: !mostlyInvalid && !noDescriptions,
        detail:
          `${board.jobs.length} jobs, ${board.invalidJobs} invalid` +
          (mostlyInvalid ? " (more than half invalid: format change?)" : "") +
          (noDescriptions ? " (no descriptions parsed: format change?)" : ""),
      });
      const first = board.jobs[0];
      if (connector.fetchQuestions && first) {
        try {
          const q = await connector.fetchQuestions(slug, first.externalJobId, http);
          results.push({
            check: `${ats}:${slug} questions (job ${first.externalJobId})`,
            ok: true,
            detail: `${q.questions.length} custom questions`,
          });
        } catch (err) {
          results.push({
            check: `${ats}:${slug} questions (job ${first.externalJobId})`,
            ok: false,
            detail: message(err),
          });
        }
      }
    } catch (err) {
      results.push({ check: `${ats}:${slug}`, ok: false, detail: message(err) });
    }
  }
  return results;
}

async function main(): Promise<number> {
  const http = createHttpClient({ userAgent: buildUserAgent(process.env.CRAWLER_CONTACT) });
  const results = await runContractCheck(http);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check}: ${r.detail}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `${failed} contract check(s) failed` : "All contract checks passed");
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(message(err));
      process.exit(1);
    },
  );
}
