/**
 * Ashby public job posting API: api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true
 */
import { z } from "zod";
import { htmlToText } from "../html-to-text";
import type { HttpClient } from "../http";
import { collapse, joinLocations, normalizeEmploymentType, parseDate, remoteFromText } from "../normalize";
import type { Connector } from "../types";
import { collectJobs, parseJson, parseSchema, slugPath } from "./common";

const AshbyJob = z.looseObject({
  id: z.string(),
  title: z.string().nullish(),
  jobUrl: z.string().nullish(),
  applyUrl: z.string().nullish(),
  location: z.string().nullish(),
  secondaryLocations: z.array(z.looseObject({ location: z.string().nullish() })).nullish(),
  department: z.string().nullish(),
  team: z.string().nullish(),
  employmentType: z.string().nullish(),
  isListed: z.boolean().nullish(),
  isRemote: z.boolean().nullish(),
  workplaceType: z.string().nullish(),
  descriptionHtml: z.string().nullish(),
  descriptionPlain: z.string().nullish(),
  publishedAt: z.string().nullish(),
});
type AshbyJob = z.infer<typeof AshbyJob>;

export const AshbyBoardSchema = z.looseObject({ jobs: z.array(AshbyJob) });

function ashbyRemote(j: AshbyJob): boolean | null {
  const w = j.workplaceType?.trim().toLowerCase();
  if (j.isRemote === true || w === "remote") return true;
  if (w === "onsite" || w === "hybrid") return false;
  return remoteFromText(j.location, ...(j.secondaryLocations ?? []).map((l) => l.location));
}

function ashbyDescription(j: AshbyJob): string | null {
  if (j.descriptionHtml?.trim()) return htmlToText(j.descriptionHtml);
  if (!j.descriptionPlain) return null;
  // Plain text: keep line breaks, collapse spaces, at most one blank line in a row.
  return (
    j.descriptionPlain
      .split(/\r?\n/)
      .map((l) => collapse(l) ?? "")
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() || null
  );
}

export const ashby: Connector = {
  ats: "ashby",

  async fetchBoard(slug, http: HttpClient) {
    const rawBody = await http.getText(
      `https://api.ashbyhq.com/posting-api/job-board/${slugPath(slug)}?includeCompensation=true`,
    );
    const data = parseSchema(AshbyBoardSchema, parseJson(rawBody, "ashby board"), "ashby board");
    const listed = data.jobs.filter((j) => j.isListed !== false);
    const { jobs, invalidJobs } = collectJobs(
      listed.map((j) => ({
        externalJobId: j.id,
        title: j.title,
        location: joinLocations(
          j.location,
          (j.secondaryLocations ?? []).map((l) => l.location),
        ),
        remote: ashbyRemote(j),
        department: j.department || j.team,
        employmentType: normalizeEmploymentType(j.employmentType),
        descriptionText: ashbyDescription(j),
        applyUrl: j.applyUrl,
        jobUrl: j.jobUrl,
        publishedAt: parseDate(j.publishedAt),
      })),
    );
    return { jobs, invalidJobs, rawBody };
  },
};
