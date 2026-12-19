import type { z } from "zod";
import { BoardFetchError } from "../http";
import { collapse, isHttpUrl } from "../normalize";
import type { SourceJob } from "../types";

/** Board slug for a URL path. Seed slugs may already be percent-encoded ("Blacksmith%20Agency"). */
export function slugPath(slug: string): string {
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    // keep as written
  }
  return encodeURIComponent(decoded);
}

export function parseJson(body: string, what: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new BoardFetchError("json", `${what}: response is not valid JSON`);
  }
}

/** Validates with Zod; a mismatch is a board failure of kind "schema" naming the first problem. */
export function parseSchema<S extends z.ZodType>(schema: S, data: unknown, what: string): z.infer<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? issue.path.join(".") : "(root)";
  throw new BoardFetchError(
    "schema",
    `${what}: unexpected response shape at ${where}: ${issue?.message ?? ""}`,
  );
}

/** Candidate job before validation; the connector fills what its ATS has. */
export interface JobDraft {
  externalJobId: string | number | null | undefined;
  title: string | null | undefined;
  location: string | null;
  remote: boolean | null;
  department: string | null | undefined;
  employmentType: SourceJob["employmentType"];
  descriptionText: string | null;
  applyUrl: string | null | undefined;
  jobUrl: string | null | undefined;
  publishedAt: Date | null;
}

/**
 * Turns drafts into valid SourceJobs: a missing id or title, or a non-http(s) URL, drops the job; an id seen
 * before in the same response keeps the first and drops the second. Both count as invalid (§8).
 */
export function collectJobs(drafts: JobDraft[]): { jobs: SourceJob[]; invalidJobs: number } {
  const jobs: SourceJob[] = [];
  const seen = new Set<string>();
  let invalidJobs = 0;
  for (const d of drafts) {
    const id =
      d.externalJobId === null || d.externalJobId === undefined ? "" : String(d.externalJobId).trim();
    const title = collapse(d.title);
    const jobUrl = d.jobUrl?.trim() || d.applyUrl?.trim();
    const applyUrl = d.applyUrl?.trim() || jobUrl;
    if (!id || !title || !isHttpUrl(jobUrl) || !isHttpUrl(applyUrl) || seen.has(id)) {
      invalidJobs++;
      continue;
    }
    seen.add(id);
    jobs.push({
      externalJobId: id,
      title,
      location: d.location,
      remote: d.remote,
      department: collapse(d.department),
      employmentType: d.employmentType,
      descriptionText: d.descriptionText || null,
      applyUrl,
      jobUrl,
      publishedAt: d.publishedAt,
    });
  }
  return { jobs, invalidJobs };
}
