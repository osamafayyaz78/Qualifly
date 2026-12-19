import type { ATS, EmploymentType, QuestionFieldType } from "@qualifly/core";
import type { companies } from "@qualifly/db";
import type { HttpClient } from "./http";

/** One job as a connector returns it (Spec 01 §5.2). */
export interface SourceJob {
  /** String even when the ATS uses numbers. */
  externalJobId: string;
  /** Whitespace collapsed. */
  title: string;
  /** Primary first, then up to 5 more, joined with " / ". */
  location: string | null;
  /** §7.4 */
  remote: boolean | null;
  department: string | null;
  employmentType: EmploymentType | null;
  /** Plain text (htmlToText); null when empty. */
  descriptionText: string | null;
  /** Passes HttpUrl. */
  applyUrl: string;
  /** Passes HttpUrl. */
  jobUrl: string;
  publishedAt: Date | null;
}

export interface QuestionOption {
  label: string;
}

/** One stored application-form question (Greenhouse custom questions, §7.5). */
export interface SourceQuestion {
  /** Greenhouse field name, e.g. "question_35150276003". */
  externalQuestionId: string;
  /** Trimmed, whitespace collapsed. */
  label: string;
  required: boolean;
  fieldType: QuestionFieldType;
  /** In the order the form shows them; null for free text. */
  options: QuestionOption[] | null;
  /** 0-based order among stored questions. */
  position: number;
}

export interface BoardResult {
  jobs: SourceJob[];
  /** Jobs dropped because a required field or URL was invalid, or because the id was listed twice. */
  invalidJobs: number;
  /** Response body exactly as received, for R2. Lever boards with several pages: a JSON array of the pages. */
  rawBody: string;
}

export interface Connector {
  ats: ATS;
  /** Throws BoardFetchError on any failure: HTTP, network, JSON or schema. */
  fetchBoard(slug: string, http: HttpClient): Promise<BoardResult>;
  /** Greenhouse only. Returns stored questions per §7.5 and the raw body. */
  fetchQuestions?(
    slug: string,
    externalJobId: string,
    http: HttpClient,
  ): Promise<{ questions: SourceQuestion[]; rawBody: string }>;
}

/** A row of the companies table. */
export type Company = typeof companies.$inferSelect;
