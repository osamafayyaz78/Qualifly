/**
 * What Spec 03 and Spec 05 read (Spec 02 §5.5, §7.7). Form-vs-description precedence is computed here, at read
 * time: a description condition is `superseded` when the same posting has a classified form condition of the same
 * type. Both stay in the result so pages can show both sentences.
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
    const formTypes = new Set(
      pc.items
        .filter((it) => it.source === "form" && it.questionStatus === "classified" && it.condition)
        .map((it) => it.condition?.type),
    );
    for (const it of pc.items) {
      if (it.source === "description" && it.condition && formTypes.has(it.condition.type))
        it.superseded = true;
    }
  }
  return result;
}
