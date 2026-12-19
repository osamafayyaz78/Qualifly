/**
 * Workable widget API (public): apply.workable.com/api/v1/widget/accounts/{slug}?details=true
 *
 * The widget lists a job once per location, with the same shortcode each time (the recorded Awesome Motive
 * board lists "AI Engineer" three times: US, India, Brazil). Rows with the same shortcode are merged into one
 * job whose locations are joined, rather than treated as duplicates (see the spec's implementation notes).
 */
import { z } from "zod";
import { htmlToText } from "../html-to-text";
import type { HttpClient } from "../http";
import { joinLocations, normalizeEmploymentType, parseDate, remoteFromText } from "../normalize";
import type { Connector } from "../types";
import { collectJobs, type JobDraft, parseJson, parseSchema, slugPath } from "./common";

const WorkableJob = z.looseObject({
  shortcode: z.string(),
  title: z.string().nullish(),
  url: z.string().nullish(),
  shortlink: z.string().nullish(),
  application_url: z.string().nullish(),
  employment_type: z.string().nullish(),
  telecommuting: z.boolean().nullish(),
  department: z.string().nullish(),
  city: z.string().nullish(),
  state: z.string().nullish(),
  country: z.string().nullish(),
  locations: z
    .array(
      z.looseObject({
        city: z.string().nullish(),
        region: z.string().nullish(),
        country: z.string().nullish(),
      }),
    )
    .nullish(),
  description: z.string().nullish(),
  published_on: z.string().nullish(),
  created_at: z.string().nullish(),
});
type WorkableJob = z.infer<typeof WorkableJob>;

export const WorkableBoardSchema = z.looseObject({ jobs: z.array(WorkableJob) });

const place = (...parts: (string | null | undefined)[]) =>
  parts.filter((p): p is string => !!p?.trim()).join(", ");

function rowLocations(j: WorkableJob): string[] {
  const locs = (j.locations ?? []).map((l) => place(l.city, l.region, l.country)).filter(Boolean);
  if (locs.length) return locs;
  const own = place(j.city, j.state, j.country);
  return own ? [own] : [];
}

function toDraft(rows: WorkableJob[]): JobDraft {
  const j = rows[0] as WorkableJob;
  // A single row keeps its own order (its first location is primary). Merged rows have no primary
  // location, so their locations are de-duplicated and sorted: the API's row order must not change
  // `location` (and with it the content hash) from one day to the next.
  const all = rows.flatMap(rowLocations);
  const locations = rows.length > 1 ? [...new Set(all)].sort((a, b) => a.localeCompare(b, "en")) : all;
  return {
    externalJobId: j.shortcode,
    title: j.title,
    location: joinLocations(locations[0], locations.slice(1)),
    remote: rows.some((r) => r.telecommuting === true) ? true : remoteFromText(...locations),
    department: j.department,
    employmentType: normalizeEmploymentType(j.employment_type),
    descriptionText: j.description ? htmlToText(j.description) : null,
    applyUrl: j.application_url,
    jobUrl: j.url || j.shortlink,
    publishedAt: parseDate(j.published_on || j.created_at),
  };
}

export const workable: Connector = {
  ats: "workable",

  async fetchBoard(slug, http: HttpClient) {
    const rawBody = await http.getText(
      `https://apply.workable.com/api/v1/widget/accounts/${slugPath(slug)}?details=true`,
    );
    const data = parseSchema(WorkableBoardSchema, parseJson(rawBody, "workable board"), "workable board");
    const byShortcode = new Map<string, WorkableJob[]>();
    for (const j of data.jobs) {
      const key = j.shortcode.trim();
      const group = byShortcode.get(key);
      if (group) group.push(j);
      else byShortcode.set(key, [j]);
    }
    return { ...collectJobs([...byShortcode.values()].map(toDraft)), rawBody };
  },
};
