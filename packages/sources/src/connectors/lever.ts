/**
 * Lever Postings API (public): api.lever.co/v0/postings/{slug}?mode=json, paged with skip/limit.
 * EU-hosted accounts live on api.eu.lever.co; on a 404 from the global host we try the EU host once (§7.2).
 */
import { z } from "zod";
import { htmlToText } from "../html-to-text";
import { BoardFetchError, type HttpClient } from "../http";
import { joinLocations, normalizeEmploymentType, parseDate, remoteFromText } from "../normalize";
import type { Connector } from "../types";
import { collectJobs, type JobDraft, parseJson, parseSchema, slugPath } from "./common";

export const LEVER_HOSTS = ["https://api.lever.co", "https://api.eu.lever.co"] as const;
export const LEVER_PAGE_SIZE = 100;
/** Safety stop: 100 pages is 10,000 postings, far above any real board. */
const MAX_PAGES = 100;

const LeverJob = z.looseObject({
  id: z.string(),
  text: z.string().nullish(),
  hostedUrl: z.string().nullish(),
  applyUrl: z.string().nullish(),
  categories: z
    .looseObject({
      location: z.string().nullish(),
      allLocations: z.array(z.string()).nullish(),
      team: z.string().nullish(),
      department: z.string().nullish(),
      commitment: z.string().nullish(),
    })
    .nullish(),
  description: z.string().nullish(),
  lists: z.array(z.looseObject({ text: z.string().nullish(), content: z.string().nullish() })).nullish(),
  additional: z.string().nullish(),
  createdAt: z.number().nullish(),
  workplaceType: z.string().nullish(),
});
type LeverJob = z.infer<typeof LeverJob>;

export const LeverPageSchema = z.array(LeverJob);

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function leverRemote(j: LeverJob): boolean | null {
  const w = j.workplaceType?.trim().toLowerCase();
  if (w === "remote") return true;
  if (w === "onsite" || w === "on-site" || w === "hybrid") return false;
  return remoteFromText(j.categories?.location, ...(j.categories?.allLocations ?? []));
}

function toDraft(j: LeverJob): JobDraft {
  const primary = j.categories?.location ?? null;
  const lists = (j.lists ?? [])
    .map((l) => `<h3>${escapeHtml(l.text ?? "")}</h3><ul>${l.content ?? ""}</ul>`)
    .join("");
  const html = `${j.description ?? ""}${lists}${j.additional ?? ""}`;
  return {
    externalJobId: j.id,
    title: j.text,
    location: joinLocations(
      primary,
      (j.categories?.allLocations ?? []).filter((l) => l !== primary),
    ),
    remote: leverRemote(j),
    department: j.categories?.team || j.categories?.department,
    employmentType: normalizeEmploymentType(j.categories?.commitment),
    descriptionText: html ? htmlToText(html) : null,
    applyUrl: j.applyUrl,
    jobUrl: j.hostedUrl,
    publishedAt: parseDate(j.createdAt),
  };
}

export const lever: Connector = {
  ats: "lever",

  async fetchBoard(slug, http: HttpClient) {
    const pageUrl = (host: string, skip: number) =>
      `${host}/v0/postings/${slugPath(slug)}?mode=json&skip=${skip}&limit=${LEVER_PAGE_SIZE}`;

    let host: string = LEVER_HOSTS[0];
    let first: string;
    try {
      first = await http.getText(pageUrl(host, 0));
    } catch (err) {
      if (!(err instanceof BoardFetchError && err.kind === "http" && err.status === 404)) throw err;
      host = LEVER_HOSTS[1];
      first = await http.getText(pageUrl(host, 0));
    }

    const bodies = [first];
    const jobs: LeverJob[] = [];
    for (let page = 0; ; page++) {
      const body = bodies[page] as string;
      const items = parseSchema(LeverPageSchema, parseJson(body, "lever board"), "lever board");
      jobs.push(...items);
      if (items.length < LEVER_PAGE_SIZE || page + 1 >= MAX_PAGES) break;
      bodies.push(await http.getText(pageUrl(host, (page + 1) * LEVER_PAGE_SIZE)));
    }

    const rawBody = bodies.length === 1 ? first : `[${bodies.join(",")}]`;
    return { ...collectJobs(jobs.map(toDraft)), rawBody };
  },
};
