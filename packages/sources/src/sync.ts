/**
 * Writes one board's fetch result to the database (Spec 01 §7.3–7.6). All writes for a board happen in one
 * transaction, with the company row locked so two crawls of the same board can never interleave.
 * Deterministic code only: what is open, edited, closed or reopened is decided here, never by an LLM.
 */
import { type ItTrack, KNOCKOUT_TAXONOMY_VERSION, newId, newShortId, slugify } from "@qualifly/core";
import {
  and,
  asc,
  companies,
  type Db,
  eq,
  inArray,
  type PostingEventType,
  postingEvents,
  postingQuestions,
  postings,
  questions,
  sql,
} from "@qualifly/db";
import { contentHash, type HashedJobFields, questionSetHash, questionTextHash } from "./hash";
import { itTrack } from "./it-filter";
import type { Company, SourceJob, SourceQuestion } from "./types";

/** Boards are disabled after this many failed runs in a row (§7.6, Q7). */
export const MAX_CONSECUTIVE_FAILURES = 7;
/** Errors stored in companies.last_error and logged are cut to this length (§9). */
export const ERROR_MAX_LENGTH = 200;

export const truncate = (s: string, max = ERROR_MAX_LENGTH) =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

/** Field names used in `posting_events.details.changed`, in contentHash order. */
export const HASHED_FIELDS = [
  "title",
  "location",
  "remote",
  "department",
  "employmentType",
  "descriptionText",
] as const satisfies readonly (keyof HashedJobFields)[];

export interface StoredPosting extends HashedJobFields {
  id: string;
  externalJobId: string;
  closedAt: Date | null;
  lastSeenAt: Date;
  contentHash: string;
  itTrack: ItTrack;
  applyUrl: string;
  jobUrl: string;
  /** Recomputed from posting_questions; "" when the posting has none. */
  questionSetHash: string;
}

export interface HashedQuestion extends SourceQuestion {
  textHash: string;
}

export async function hashQuestions(qs: SourceQuestion[]): Promise<HashedQuestion[]> {
  return Promise.all(qs.map(async (q) => ({ ...q, textHash: await questionTextHash(q) })));
}

/** Every stored posting of a board (open and closed), keyed by external job id. */
export async function loadBoardPostings(
  db: Db,
  board: Pick<Company, "ats" | "boardSlug">,
): Promise<Map<string, StoredPosting>> {
  const onBoard = and(eq(postings.ats, board.ats), eq(postings.boardSlug, board.boardSlug));
  const rows = await db
    .select({
      id: postings.id,
      externalJobId: postings.externalJobId,
      closedAt: postings.closedAt,
      lastSeenAt: postings.lastSeenAt,
      title: postings.title,
      location: postings.location,
      remote: postings.remote,
      department: postings.department,
      employmentType: postings.employmentType,
      descriptionText: postings.descriptionText,
      contentHash: postings.contentHash,
      itTrack: postings.itTrack,
      applyUrl: postings.applyUrl,
      jobUrl: postings.jobUrl,
    })
    .from(postings)
    .where(onBoard);
  const qrows = await db
    .select({
      postingId: postingQuestions.postingId,
      textHash: questions.textHash,
      required: postingQuestions.required,
    })
    .from(postingQuestions)
    .innerJoin(questions, eq(questions.id, postingQuestions.questionId))
    .innerJoin(postings, eq(postings.id, postingQuestions.postingId))
    // Form questions only: normalization (Spec 02) also links description requirements here, and counting those made
    // every normalized posting look edited on the next crawl (D48).
    .where(and(onBoard, eq(questions.source, "form")))
    .orderBy(asc(postingQuestions.postingId), asc(postingQuestions.position));

  const sets = new Map<string, { textHash: string; required: boolean }[]>();
  for (const q of qrows) {
    const list = sets.get(q.postingId) ?? [];
    list.push({ textHash: q.textHash, required: q.required });
    sets.set(q.postingId, list);
  }
  const out = new Map<string, StoredPosting>();
  for (const r of rows) {
    out.set(r.externalJobId, { ...r, questionSetHash: await questionSetHash(sets.get(r.id) ?? []) });
  }
  return out;
}

/**
 * Greenhouse postings whose questions to fetch this run (§7.5): IT jobs that are new, closed (about to
 * reopen) or changed, and every IT job on question-recheck runs.
 */
export async function jobsNeedingQuestions(
  jobs: SourceJob[],
  stored: Map<string, StoredPosting>,
  recheck: boolean,
): Promise<string[]> {
  const out: string[] = [];
  for (const job of jobs) {
    if (!itTrack(job.title)) continue;
    const row = stored.get(job.externalJobId);
    if (recheck || !row || row.closedAt) out.push(job.externalJobId);
    else if ((await contentHash(job, row.questionSetHash)) !== row.contentHash) out.push(job.externalJobId);
  }
  return out;
}

/** Inserts questions whose (text_hash, 'form', taxonomy) is new; returns textHash → id for all of them. */
export async function upsertQuestions(db: Db, qs: HashedQuestion[]): Promise<Map<string, string>> {
  const unique = new Map<string, HashedQuestion>();
  for (const q of qs) if (!unique.has(q.textHash)) unique.set(q.textHash, q);
  // Sorted, so concurrent board transactions insert shared questions in the same order (no deadlocks).
  const sorted = [...unique.values()].sort((a, b) => (a.textHash < b.textHash ? -1 : 1));
  const ids = new Map<string, string>();
  for (let i = 0; i < sorted.length; i += 500) {
    const chunk = sorted.slice(i, i + 500);
    await db
      .insert(questions)
      .values(
        chunk.map((q) => ({
          id: newId(),
          textHash: q.textHash,
          text: q.label,
          source: "form" as const,
          fieldType: q.fieldType,
          options: q.options,
          status: "pending" as const,
          taxonomyVersion: KNOCKOUT_TAXONOMY_VERSION,
        })),
      )
      .onConflictDoNothing({ target: [questions.textHash, questions.source, questions.taxonomyVersion] });
    const rows = await db
      .select({ id: questions.id, textHash: questions.textHash })
      .from(questions)
      .where(
        and(
          inArray(
            questions.textHash,
            chunk.map((q) => q.textHash),
          ),
          eq(questions.source, "form"),
          eq(questions.taxonomyVersion, KNOCKOUT_TAXONOMY_VERSION),
        ),
      );
    for (const r of rows) ids.set(r.textHash, r.id);
  }
  return ids;
}

export interface SyncCounts {
  nonIt: number;
  opened: number;
  edited: number;
  closed: number;
  reopened: number;
  /** Postings that could not be inserted (short_id collisions five times in a row). */
  insertFailures: number;
}

function changedFields(job: SourceJob, row: StoredPosting, newQuestionSetHash: string): string[] {
  const changed: string[] = HASHED_FIELDS.filter((f) => job[f] !== row[f]);
  if (newQuestionSetHash !== row.questionSetHash) changed.push("questions");
  return changed;
}

export interface SyncInput {
  company: Company;
  jobs: SourceJob[];
  /** Questions fetched this run, per external job id. Postings not in the map keep their stored set. */
  questions: Map<string, HashedQuestion[]>;
  now: Date;
}

/** §7.3 + §7.5: one board, one transaction. Throws only on database errors. */
export async function syncBoard(db: Db, input: SyncInput): Promise<SyncCounts> {
  const { jobs, now } = input;
  const counts: SyncCounts = { nonIt: 0, opened: 0, edited: 0, closed: 0, reopened: 0, insertFailures: 0 };

  await db.transaction(async (tx) => {
    const [company] = await tx
      .select()
      .from(companies)
      .where(eq(companies.id, input.company.id))
      .for("update");
    if (!company) throw new Error(`company ${input.company.id} not found`);
    const previousSuccess = company.lastSuccessAt;
    const stored = await loadBoardPostings(tx, company);
    const questionIds = await upsertQuestions(tx, [...input.questions.values()].flat());

    const events: (typeof postingEvents.$inferInsert)[] = [];
    const event = (
      postingId: string,
      type: PostingEventType,
      details: Record<string, unknown> | null = null,
    ) => events.push({ id: newId(), postingId, type, occurredAt: now, details });
    const seenOnly: string[] = [];
    const seen = new Set<string>();

    const replaceQuestions = async (postingId: string, qs: HashedQuestion[], hadRows: boolean) => {
      if (hadRows)
        await tx
          .delete(postingQuestions)
          .where(
            and(
              eq(postingQuestions.postingId, postingId),
              inArray(
                postingQuestions.questionId,
                tx.select({ id: questions.id }).from(questions).where(eq(questions.source, "form")),
              ),
            ),
          );
      if (qs.length === 0) return;
      await tx.insert(postingQuestions).values(
        qs.map((q) => ({
          postingId,
          questionId: questionIds.get(q.textHash) as string,
          required: q.required,
          position: q.position,
        })),
      );
    };

    const close = async (row: StoredPosting, details: Record<string, unknown>) => {
      await tx.update(postings).set({ closedAt: now, updatedAt: now }).where(eq(postings.id, row.id));
      event(row.id, "closed", details);
      counts.closed++;
    };

    for (const job of jobs) {
      seen.add(job.externalJobId);
      const row = stored.get(job.externalJobId);
      const track = itTrack(job.title);
      if (!track) {
        counts.nonIt++;
        // A stored posting retitled out of IT is closed, never deleted (Q17).
        if (row && !row.closedAt) await close(row, { reason: "retitled_out_of_it", title: job.title });
        continue;
      }

      // The same question twice on one form is stored once (posting_questions is keyed by question).
      const fetched = input.questions.get(job.externalJobId);
      const qs = fetched
        ? fetched.filter((q, i) => fetched.findIndex((x) => x.textHash === q.textHash) === i)
        : null;
      const qsetHash = qs ? await questionSetHash(qs) : (row?.questionSetHash ?? "");
      const hash = await contentHash(job, qsetHash);
      const fields = {
        title: job.title,
        location: job.location,
        remote: job.remote,
        department: job.department,
        employmentType: job.employmentType,
        descriptionText: job.descriptionText,
        applyUrl: job.applyUrl,
        jobUrl: job.jobUrl,
        itTrack: track.track,
        contentHash: hash,
      };

      if (!row) {
        const id = newId();
        const companySlug = slugify(company.name) || slugify(company.boardSlug) || "company";
        const titleSlug = slugify(job.title) || "job";
        let inserted = false;
        for (let attempt = 0; attempt < 5 && !inserted; attempt++) {
          const shortId = newShortId();
          const res = await tx
            .insert(postings)
            .values({
              id,
              companyId: company.id,
              ats: company.ats,
              boardSlug: company.boardSlug,
              externalJobId: job.externalJobId,
              ...fields,
              shortId,
              urlSlug: `${companySlug}/${titleSlug}-${shortId}`,
              firstSeenAt: now,
              lastSeenAt: now,
              lastChangedAt: now,
              normalizationStatus: "pending",
            })
            .onConflictDoNothing()
            .returning({ id: postings.id });
          inserted = res.length > 0;
        }
        if (!inserted) {
          counts.insertFailures++;
          continue;
        }
        if (qs) await replaceQuestions(id, qs, false);
        event(id, "opened");
        counts.opened++;
        continue;
      }

      const hashChanged = hash !== row.contentHash;
      const changed = hashChanged ? changedFields(job, row, qsetHash) : [];
      // A different hash with no different field is not an edit: the stored hash was computed from something else
      // (before D48, from description requirements too). It is corrected silently, with no event and no re-queue.
      const contentChanged = changed.length > 0;
      const questionsChanged = qs !== null && qsetHash !== row.questionSetHash;
      const urlsChanged = job.applyUrl !== row.applyUrl || job.jobUrl !== row.jobUrl;

      if (row.closedAt || contentChanged) {
        // Only report fields as changed when the content really changed (retention may have cleared
        // description_text on a closed posting without touching its hash).
        // A reopened posting always gets its fields back (retention may have cleared the description);
        // it is re-queued for normalization when its content changed or its description had been cleared.
        const requeue = contentChanged || (row.closedAt !== null && row.descriptionText === null);
        await tx
          .update(postings)
          .set(
            contentChanged || row.closedAt
              ? {
                  ...fields,
                  closedAt: null,
                  lastSeenAt: now,
                  ...(contentChanged ? { lastChangedAt: now } : {}),
                  ...(requeue ? { normalizationStatus: "pending" as const } : {}),
                  updatedAt: now,
                }
              : {
                  applyUrl: job.applyUrl,
                  jobUrl: job.jobUrl,
                  closedAt: null,
                  lastSeenAt: now,
                  updatedAt: now,
                },
          )
          .where(eq(postings.id, row.id));
        if (row.closedAt) {
          event(row.id, "reopened", changed.length ? { changed } : null);
          counts.reopened++;
        } else {
          event(row.id, "edited", { changed });
          counts.edited++;
        }
      } else if (urlsChanged || hashChanged) {
        // Links are not part of the content hash; keep them (and a corrected hash) current without recording an edit.
        await tx
          .update(postings)
          .set({
            applyUrl: job.applyUrl,
            jobUrl: job.jobUrl,
            contentHash: hash,
            lastSeenAt: now,
            updatedAt: now,
          })
          .where(eq(postings.id, row.id));
      } else {
        seenOnly.push(row.id);
      }
      if (questionsChanged && qs) await replaceQuestions(row.id, qs, row.questionSetHash !== "");
    }

    for (let i = 0; i < seenOnly.length; i += 1000) {
      await tx
        .update(postings)
        .set({ lastSeenAt: now })
        .where(inArray(postings.id, seenOnly.slice(i, i + 1000)));
    }

    // Open postings missing from this response (Q6): close only if they were also missing from the previous
    // successful fetch. A board with no previous success never closes anything.
    if (previousSuccess) {
      for (const row of stored.values()) {
        if (row.closedAt || seen.has(row.externalJobId)) continue;
        if (row.lastSeenAt.getTime() < previousSuccess.getTime()) await close(row, { reason: "not_listed" });
      }
    }

    for (let i = 0; i < events.length; i += 1000)
      await tx.insert(postingEvents).values(events.slice(i, i + 1000));

    await tx
      .update(companies)
      .set({
        lastFetchedAt: now,
        // Never move backwards: an older, slower crawl of the same board must not delay closes.
        lastSuccessAt: sql`greatest(${companies.lastSuccessAt}, ${now.toISOString()}::timestamptz)`,
        consecutiveFailures: 0,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(companies.id, company.id));
  });

  return counts;
}

/** §7.6: count the failure, store a short error, disable the board on its 7th failure in a row. */
export async function recordBoardFailure(
  db: Db,
  companyId: string,
  message: string,
  now: Date,
): Promise<{ disabledNow: boolean; consecutiveFailures: number }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(companies)
      .set({
        lastFetchedAt: now,
        consecutiveFailures: sql`${companies.consecutiveFailures} + 1`,
        lastError: truncate(message),
        updatedAt: now,
      })
      .where(eq(companies.id, companyId))
      .returning({ consecutiveFailures: companies.consecutiveFailures, enabled: companies.enabled });
    if (!row) throw new Error(`company ${companyId} not found`);
    const disabledNow = row.enabled && row.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
    if (disabledNow) await tx.update(companies).set({ enabled: false }).where(eq(companies.id, companyId));
    return { disabledNow, consecutiveFailures: row.consecutiveFailures };
  });
}
