/**
 * Initial schema (Spec 00 §6.2), amended by Spec 01 §6.1 (posting department and employment type,
 * question field type and options) and Spec 02 §6.1 (question conditions array, method, attempts and last error;
 * posting language and normalization attempts; LLM cache tokens).
 * Conventions: UUIDv7 ids generated in code, timestamptz in UTC, enumerated values stored as text
 * and validated by the Zod enums in @qualifly/core (no Postgres enum types), foreign keys indexed.
 */
import type {
  ATS,
  Condition,
  ConditionSource,
  EmploymentType,
  ItTrack,
  KnockoutType,
  PostingSummary,
  QuestionFieldType,
  QuestionVerdict,
} from "@qualifly/core";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

export type NormalizationStatus = "pending" | "done" | "failed" | "budget_paused" | "skipped";
/** Detected posting language (Spec 02 §7.1); null until detected. */
export type PostingLanguage = "en" | "other";
/** How a question's conditions were decided (Spec 02 §6.1); null while pending. `failed_attempts`: review after 3 failed runs. */
export type ClassificationMethod = "skip_rule" | "override" | "llm_small" | "llm_large" | "failed_attempts";
export type PostingEventType = "opened" | "edited" | "closed" | "reopened" | "reposted";
export type QuestionStatus = "pending" | "classified" | "needs_review";
export type InboundEmailKind = "confirmation" | "rejection" | "other";
export type RejectionMechanism =
  "likely_automated" | "likely_batch_close" | "likely_human" | "posting_closed" | "unknown";
export interface QuestionOption {
  label: string;
}
export type JobRunStatus = "running" | "succeeded" | "failed";

export const companies = pgTable(
  "companies",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    ats: text("ats").$type<ATS>().notNull(),
    boardSlug: text("board_slug").notNull(),
    isStaffing: boolean("is_staffing").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    lastFetchedAt: ts("last_fetched_at"),
    lastSuccessAt: ts("last_success_at"),
    lastError: text("last_error"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("companies_ats_board_slug_key").on(t.ats, t.boardSlug)],
);

export const postings = pgTable(
  "postings",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id),
    ats: text("ats").$type<ATS>().notNull(),
    boardSlug: text("board_slug").notNull(),
    externalJobId: text("external_job_id").notNull(),
    title: text("title").notNull(),
    itTrack: text("it_track").$type<ItTrack>().notNull(),
    location: text("location"),
    remote: boolean("remote"),
    /** Spec 01 (Q9). */
    department: text("department"),
    employmentType: text("employment_type").$type<EmploymentType>(),
    applyUrl: text("apply_url").notNull(),
    jobUrl: text("job_url").notNull(),
    /** Cleared 90 days after closed_at. */
    descriptionText: text("description_text"),
    contentHash: text("content_hash").notNull(),
    shortId: text("short_id").notNull(),
    urlSlug: text("url_slug").notNull(),
    firstSeenAt: ts("first_seen_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull(),
    lastChangedAt: ts("last_changed_at").notNull(),
    closedAt: ts("closed_at"),
    repostedFromId: uuid("reposted_from_id").references((): AnyPgColumn => postings.id),
    normalizationStatus: text("normalization_status")
      .$type<NormalizationStatus>()
      .notNull()
      .default("pending"),
    /** Spec 02 §7.1: `en` · `other` · null until detected. */
    language: text("language").$type<PostingLanguage>(),
    /** Spec 02 §7.5: failed description-extraction runs in a row; `failed` after 3. */
    normalizationAttempts: integer("normalization_attempts").notNull().default(0),
    /** When the last failed extraction was counted; attempts older than last_changed_at no longer count. */
    normalizationAttemptedAt: ts("normalization_attempted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("postings_identity_key").on(t.ats, t.boardSlug, t.externalJobId),
    uniqueIndex("postings_short_id_key").on(t.shortId),
    uniqueIndex("postings_url_slug_key").on(t.urlSlug),
    index("postings_closed_at_idx").on(t.closedAt),
    index("postings_company_id_idx").on(t.companyId),
    index("postings_it_track_idx").on(t.itTrack),
    index("postings_reposted_from_id_idx").on(t.repostedFromId),
  ],
);

export const postingEvents = pgTable(
  "posting_events",
  {
    id: uuid("id").primaryKey(),
    postingId: uuid("posting_id")
      .notNull()
      .references(() => postings.id),
    type: text("type").$type<PostingEventType>().notNull(),
    occurredAt: ts("occurred_at").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>(),
  },
  (t) => [index("posting_events_posting_id_occurred_at_idx").on(t.postingId, t.occurredAt)],
);

export const questions = pgTable(
  "questions",
  {
    id: uuid("id").primaryKey(),
    textHash: text("text_hash").notNull(),
    text: text("text").notNull(),
    source: text("source").$type<ConditionSource>().notNull(),
    /** Spec 01: form questions only; null for description-sourced questions (Spec 02). */
    fieldType: text("field_type").$type<QuestionFieldType>(),
    /** Spec 01: answer options in form order; null for free text. */
    options: jsonb("options").$type<QuestionOption[]>(),
    /** Type of the first condition, for filtering; null when the question has none (Spec 02 §6.1). */
    knockoutType: text("knockout_type").$type<KnockoutType>(),
    /** Spec 02 (Q2): core Conditions once classified (possibly empty); null while pending. */
    conditions: jsonb("conditions").$type<Condition[]>(),
    confidence: real("confidence"),
    status: text("status").$type<QuestionStatus>().notNull().default("pending"),
    taxonomyVersion: text("taxonomy_version").notNull(),
    promptVersion: text("prompt_version"),
    model: text("model"),
    method: text("method").$type<ClassificationMethod>(),
    /** Failed classification runs (Spec 02 §7.4); `needs_review` after 3. */
    attempts: integer("attempts").notNull().default(0),
    /** Last failure, at most 200 characters. */
    lastError: text("last_error"),
    createdAt: createdAt(),
    classifiedAt: ts("classified_at"),
  },
  (t) => [uniqueIndex("questions_text_hash_source_taxonomy_key").on(t.textHash, t.source, t.taxonomyVersion)],
);

export const postingQuestions = pgTable(
  "posting_questions",
  {
    postingId: uuid("posting_id")
      .notNull()
      .references(() => postings.id),
    questionId: uuid("question_id")
      .notNull()
      .references(() => questions.id),
    required: boolean("required").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.postingId, t.questionId] }),
    index("posting_questions_question_id_idx").on(t.questionId),
  ],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    email: text("email").notNull(),
    createdAt: createdAt(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [uniqueIndex("users_email_lower_key").on(sql`lower(${t.email})`)],
);

export const answerProfiles = pgTable("answer_profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  /** Token from @qualifly/platform Crypto.encrypt. */
  encryptedPayload: text("encrypted_payload").notNull(),
  schemaVersion: integer("schema_version").notNull(),
  updatedAt: updatedAt(),
});

export const checks = pgTable(
  "checks",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    postingId: uuid("posting_id")
      .notNull()
      .references(() => postings.id),
    summary: jsonb("summary").$type<PostingSummary>().notNull(),
    verdicts: jsonb("verdicts").$type<QuestionVerdict[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("checks_user_id_created_at_idx").on(t.userId, t.createdAt),
    index("checks_posting_id_idx").on(t.postingId),
  ],
);

/** Placeholder shaped for Spec 08, which may amend it. */
export const inboundEmails = pgTable(
  "inbound_emails",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    receivedAt: ts("received_at").notNull(),
    kind: text("kind").$type<InboundEmailKind>().notNull(),
    senderDomain: text("sender_domain"),
    parsed: jsonb("parsed").$type<Record<string, unknown>>(),
    rawBlobKey: text("raw_blob_key"),
    rawDeletedAt: ts("raw_deleted_at"),
    createdAt: createdAt(),
  },
  (t) => [index("inbound_emails_user_id_received_at_idx").on(t.userId, t.receivedAt)],
);

/** Placeholder shaped for Spec 08, which may amend it. */
export const rejections = pgTable(
  "rejections",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    postingId: uuid("posting_id").references(() => postings.id),
    companyName: text("company_name").notNull(),
    roleTitle: text("role_title").notNull(),
    appliedAt: ts("applied_at"),
    rejectedAt: ts("rejected_at").notNull(),
    mechanism: text("mechanism").$type<RejectionMechanism>().notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    index("rejections_user_id_rejected_at_idx").on(t.userId, t.rejectedAt),
    index("rejections_posting_id_idx").on(t.postingId),
  ],
);

export const jobRuns = pgTable(
  "job_runs",
  {
    id: uuid("id").primaryKey(),
    kind: text("kind").notNull(),
    startedAt: ts("started_at").notNull(),
    finishedAt: ts("finished_at"),
    status: text("status").$type<JobRunStatus>().notNull(),
    stats: jsonb("stats").$type<Record<string, unknown>>(),
  },
  (t) => [index("job_runs_kind_started_at_idx").on(t.kind, t.startedAt)],
);

export const llmUsage = pgTable(
  "llm_usage",
  {
    id: uuid("id").primaryKey(),
    at: ts("at").notNull().defaultNow(),
    purpose: text("purpose").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    /** Spec 02 §5.2: prompt-cache tokens, priced separately. */
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull(),
    ok: boolean("ok").notNull(),
    jobRunId: uuid("job_run_id").references(() => jobRuns.id),
  },
  (t) => [index("llm_usage_at_idx").on(t.at), index("llm_usage_job_run_id_idx").on(t.jobRunId)],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: updatedAt(),
});
