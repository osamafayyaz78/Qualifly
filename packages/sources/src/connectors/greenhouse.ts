/**
 * Greenhouse Job Board API (official, public): boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
 * and per job .../jobs/{id}?questions=true for custom application questions (Spec 01 §7.5).
 */
import type { QuestionFieldType } from "@qualifly/core";
import { z } from "zod";
import { htmlToText } from "../html-to-text";
import type { HttpClient } from "../http";
import { collapse, joinLocations, normalizeEmploymentType, parseDate, remoteFromText } from "../normalize";
import type { Connector, SourceQuestion } from "../types";
import { collectJobs, parseJson, parseSchema, slugPath } from "./common";

const API = "https://boards-api.greenhouse.io/v1/boards";

const Named = z.looseObject({ name: z.string().nullish() });
const Metadata = z.looseObject({ name: z.string().nullish(), value: z.unknown() });

const GreenhouseJob = z.looseObject({
  id: z.union([z.number(), z.string()]),
  title: z.string().nullish(),
  absolute_url: z.string().nullish(),
  location: Named.nullish(),
  offices: z.array(z.looseObject({ name: z.string().nullish(), location: z.string().nullish() })).nullish(),
  departments: z.array(Named).nullish(),
  metadata: z.array(Metadata).nullish(),
  content: z.string().nullish(),
  first_published: z.string().nullish(),
  updated_at: z.string().nullish(),
});
type GreenhouseJob = z.infer<typeof GreenhouseJob>;

export const GreenhouseBoardSchema = z.looseObject({ jobs: z.array(GreenhouseJob) });

const QuestionField = z.looseObject({
  name: z.string(),
  type: z.string().nullish(),
  values: z.array(z.looseObject({ label: z.union([z.string(), z.number()]).nullish() })).nullish(),
});
const Question = z.looseObject({
  label: z.string().nullish(),
  required: z.boolean().nullish(),
  fields: z.array(QuestionField).nullish(),
});

export const GreenhouseQuestionsSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  questions: z.array(Question).nullish(),
  location_questions: z.array(z.unknown()).nullish(),
  compliance: z.unknown(),
  demographic_questions: z.unknown(),
});

/** Custom questions only; standard fields, location, compliance and demographic questions are never stored. */
const CUSTOM_FIELD = /^question_\d+$/;
/** Documented for readers; these never match CUSTOM_FIELD. */
export const GREENHOUSE_STANDARD_FIELDS = [
  "first_name",
  "last_name",
  "preferred_name",
  "email",
  "phone",
  "resume",
  "resume_text",
  "cover_letter",
  "cover_letter_text",
] as const;

const FIELD_TYPES: Record<string, QuestionFieldType> = {
  input_text: "text",
  textarea: "textarea",
  multi_value_single_select: "single_select",
  multi_value_multi_select: "multi_select",
  input_file: "file",
};

function metaText(job: GreenhouseJob, ...names: string[]): string | null {
  for (const name of names) {
    const m = job.metadata?.find((x) => x.name?.trim().toLowerCase() === name);
    if (!m) continue;
    const v = m.value;
    const text = Array.isArray(v) ? v.filter((x) => typeof x === "string").join(", ") : v;
    if (typeof text === "string" && text.trim()) return text;
    if (typeof text === "number") return String(text);
  }
  return null;
}

/** Stored questions from a `?questions=true` response, in form order (§7.5). */
export function parseGreenhouseQuestions(data: z.infer<typeof GreenhouseQuestionsSchema>): SourceQuestion[] {
  const out: SourceQuestion[] = [];
  for (const q of data.questions ?? []) {
    const field = q.fields?.find((f) => CUSTOM_FIELD.test(f.name));
    const label = collapse(q.label);
    if (!field || !label) continue;
    const options = (field.values ?? [])
      .map((v) => collapse(v.label === null || v.label === undefined ? null : String(v.label)))
      .filter((l): l is string => l !== null)
      .map((l) => ({ label: l }));
    out.push({
      externalQuestionId: field.name,
      label,
      required: q.required === true,
      fieldType: FIELD_TYPES[field.type ?? ""] ?? "other",
      options: options.length ? options : null,
      position: out.length,
    });
  }
  return out;
}

export const greenhouse: Connector = {
  ats: "greenhouse",

  async fetchBoard(slug, http: HttpClient) {
    const rawBody = await http.getText(`${API}/${slugPath(slug)}/jobs?content=true`);
    const data = parseSchema(
      GreenhouseBoardSchema,
      parseJson(rawBody, "greenhouse board"),
      "greenhouse board",
    );
    const { jobs, invalidJobs } = collectJobs(
      data.jobs.map((j) => {
        const primary = j.location?.name ?? null;
        const officeNames = (j.offices ?? []).map((o) => o.location || o.name);
        const description = j.content ? htmlToText(j.content) : null;
        const metaRemote = metaText(j, "location type", "workplace type", "remote");
        return {
          externalJobId: j.id,
          title: j.title,
          location: joinLocations(
            primary,
            officeNames.filter((x) => x && x !== primary),
          ),
          remote:
            (metaRemote ? remoteFromText(metaRemote) : null) ??
            remoteFromText(primary, ...(j.offices ?? []).flatMap((o) => [o.name, o.location])),
          department: j.departments?.[0]?.name,
          employmentType: normalizeEmploymentType(metaText(j, "employment type", "employment")),
          descriptionText: description,
          applyUrl: j.absolute_url,
          jobUrl: j.absolute_url,
          publishedAt: parseDate(j.first_published || j.updated_at),
        };
      }),
    );
    return { jobs, invalidJobs, rawBody };
  },

  async fetchQuestions(slug, externalJobId, http: HttpClient) {
    const rawBody = await http.getText(
      `${API}/${slugPath(slug)}/jobs/${encodeURIComponent(externalJobId)}?questions=true`,
    );
    const data = parseSchema(
      GreenhouseQuestionsSchema,
      parseJson(rawBody, "greenhouse questions"),
      "greenhouse questions",
    );
    return { questions: parseGreenhouseQuestions(data), rawBody };
  },
};
