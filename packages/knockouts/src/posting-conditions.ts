/**
 * What Spec 03 and Spec 05 read (Spec 02 §5.5, §7.7). Form-vs-description precedence is computed here, at read
 * time: a description condition is `superseded` when the same posting has a classified form condition of the same
 * type that is at least as specific (D37). Both stay in the result so pages can show both sentences.
 */
import type { Condition } from "@qualifly/core";
import {
  asc,
  type Db,
  eq,
  inArray,
  type NormalizationStatus,
  type PostingLanguage,
  postingQuestions,
  postings,
  type QuestionStatus,
  questions,
  sql,
} from "@qualifly/db";

export interface PostingConditionItem {
  questionId: string;
  source: "form" | "description";
  /** Form: the form's required flag; description: always true. */
  required: boolean;
  questionStatus: QuestionStatus;
  /** Exact question label or description sentence. */
  sourceText: string;
  /** null when the question has no conditions or is not yet classified. */
  condition: Condition | null;
  superseded: boolean;
}

export interface PostingConditions {
  postingId: string;
  status: NormalizationStatus;
  language: PostingLanguage | null;
  items: PostingConditionItem[];
}

const CHUNK = 1000;

export async function loadPostingConditions(
  db: Db,
  postingIds: string[],
): Promise<Map<string, PostingConditions>> {
  const result = new Map<string, PostingConditions>();
  const ids = [...new Set(postingIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const heads = await db
      .select({ id: postings.id, status: postings.normalizationStatus, language: postings.language })
      .from(postings)
      .where(inArray(postings.id, chunk));
    for (const h of heads)
      result.set(h.id, { postingId: h.id, status: h.status, language: h.language, items: [] });

    const rows = await db
      .select({
        postingId: postingQuestions.postingId,
        required: postingQuestions.required,
        position: postingQuestions.position,
        questionId: questions.id,
        source: questions.source,
        status: questions.status,
        text: questions.text,
        conditions: questions.conditions,
      })
      .from(postingQuestions)
      .innerJoin(questions, eq(questions.id, postingQuestions.questionId))
      .where(inArray(postingQuestions.postingId, chunk))
      .orderBy(
        asc(postingQuestions.postingId),
        sql`case when ${questions.source} = 'form' then 0 else 1 end`,
        asc(postingQuestions.position),
      );

    for (const r of rows) {
      const pc = result.get(r.postingId);
      if (!pc) continue;
      const known = r.status === "pending" ? null : r.conditions;
      const base = {
        questionId: r.questionId,
        source: r.source,
        required: r.source === "description" ? true : r.required,
        questionStatus: r.status,
        sourceText: r.text,
        superseded: false,
      };
      if (!known || known.length === 0) pc.items.push({ ...base, condition: null });
      else for (const condition of known) pc.items.push({ ...base, condition });
    }
  }

  for (const pc of result.values()) {
    const form = pc.items
      .filter((it) => it.source === "form" && it.questionStatus === "classified" && it.condition)
      .map((it) => it.condition as Condition);
    for (const it of pc.items) {
      if (it.source !== "description" || !it.condition) continue;
      const desc = it.condition;
      it.superseded = form.some((f) => f.type === desc.type && formCoversDescription(f, desc));
    }
  }
  return result;
}

const subset = (a: readonly string[], b: readonly string[]) => a.every((x) => b.includes(x));
const CEFR = ["A1", "A2", "B1", "B2", "C1", "C2"];
const DEGREE = ["bachelor", "master", "phd"];

/**
 * D37: may the form condition `f` stand in for the description condition `d` of the same type? Only when the form is
 * at least as specific, so a vaguer form question never hides a stricter sentence:
 * - sponsorship: not when the form leaves `sponsorshipAvailable` unstated (null) and the description states it;
 * - location: not when the description allows a country, region or subdivision the form does not, names a
 *   subdivision while the form allows whole countries, or excludes a country the form does not;
 * - work authorization: not when the description names a country the form does not;
 * - min_experience: not when the description asks for more years; degree: not for a higher level;
 * - language: not for another language, or when the form has no level and the description has one (or a higher one);
 * - timezone: not when the form states no zone, window or overlap and the description does;
 * - salary: not when the form has no range and the description has one;
 * - every other type (onsite, certification, clearance, start_date, other_required): the form wins.
 */
export function formCoversDescription(f: Condition, d: Condition): boolean {
  if (f.type !== d.type) return false;
  switch (f.type) {
    case "sponsorship":
      return f.sponsorshipAvailable !== null || (d as typeof f).sponsorshipAvailable === null;
    case "location": {
      const dl = d as typeof f;
      if (dl.allowedSubdivisions.length > 0 && !subset(dl.allowedSubdivisions, f.allowedSubdivisions))
        return false;
      if (!subset(dl.allowedCountries, f.allowedCountries)) return false;
      if (!subset(dl.allowedRegions, f.allowedRegions)) return false;
      if (!subset(dl.excludedCountries, f.excludedCountries)) return false;
      return true;
    }
    case "work_authorization":
      return subset((d as typeof f).countries, f.countries);
    case "min_experience":
      return (d as typeof f).years <= f.years;
    case "degree":
      return DEGREE.indexOf((d as typeof f).minLevel) <= DEGREE.indexOf(f.minLevel);
    case "language": {
      const dl = d as typeof f;
      if (dl.language !== f.language) return false;
      if (dl.minLevel === null) return true;
      return f.minLevel !== null && CEFR.indexOf(dl.minLevel) <= CEFR.indexOf(f.minLevel);
    }
    case "timezone": {
      const dt = d as typeof f;
      const formStates = f.timezones.length > 0 || f.utcWindow !== null || f.minOverlapHours !== null;
      const descStates = dt.timezones.length > 0 || dt.utcWindow !== null || dt.minOverlapHours !== null;
      return formStates || !descStates;
    }
    case "salary":
      return f.range !== null || (d as typeof f).range === null;
    default:
      return true;
  }
}
