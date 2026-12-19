/**
 * Retention (Spec 01 §7.9, Spec 00 §7.2): description text is cleared 90 days after a posting closed.
 * Nothing else is deleted; posting metadata and events are kept. R2 expiry is the bucket's lifecycle rule.
 */
import { and, type Db, isNotNull, lt, postings } from "@qualifly/db";

export const DESCRIPTION_RETENTION_DAYS = 90;

export async function runRetention(db: Db, now: Date = new Date()): Promise<{ descriptionsCleared: number }> {
  const cutoff = new Date(now.getTime() - DESCRIPTION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .update(postings)
    .set({ descriptionText: null, updatedAt: now })
    .where(and(lt(postings.closedAt, cutoff), isNotNull(postings.descriptionText)))
    .returning({ id: postings.id });
  return { descriptionsCleared: rows.length };
}
