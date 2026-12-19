/**
 * Seed list of company boards (Spec 01 §6.3, §7.8, Q1). Upserted on every daily run; never deletes a company
 * and never changes `enabled`. The JSON file is imported statically, so this also works outside Node.
 */
import { ATS, newId } from "@qualifly/core";
import { companies, type Db, eq } from "@qualifly/db";
import { z } from "zod";
import seedFile from "../seed/companies.json" with { type: "json" };

export const SeedEntry = z.object({
  name: z.string().min(1),
  ats: ATS,
  /** As the ATS spells it, and stored that way (some boards are case-sensitive); matched case-insensitively. */
  slug: z.string().min(1),
  staffing: z.boolean(),
  /** Where the entry came from, for audit. */
  source: z.string(),
});
export type SeedEntry = z.infer<typeof SeedEntry>;

/** The checked-in seed file, unvalidated (seedCompanies validates it). */
export const SEED_COMPANIES: readonly unknown[] = seedFile;

/** Validates every entry and rejects duplicate (ats, slug) pairs, before any write. */
export function parseSeed(entries: readonly unknown[]): SeedEntry[] {
  const parsed = z.array(SeedEntry).parse(entries);
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const e of parsed) {
    const key = `${e.ats}:${e.slug.toLowerCase()}`;
    if (seen.has(key)) dupes.push(key);
    seen.add(key);
  }
  if (dupes.length) throw new Error(`Seed file has duplicate boards: ${dupes.join(", ")}`);
  return parsed;
}

export async function seedCompanies(
  db: Db,
  entries: readonly unknown[] = SEED_COMPANIES,
): Promise<{ inserted: number; updated: number; total: number }> {
  const seed = parseSeed(entries);
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({
        id: companies.id,
        ats: companies.ats,
        boardSlug: companies.boardSlug,
        name: companies.name,
        isStaffing: companies.isStaffing,
      })
      .from(companies);
    const byKey = new Map(existing.map((c) => [`${c.ats}:${c.boardSlug.toLowerCase()}`, c]));
    const toInsert: (typeof companies.$inferInsert)[] = [];
    let updated = 0;
    for (const e of seed) {
      const row = byKey.get(`${e.ats}:${e.slug.toLowerCase()}`);
      if (!row) {
        toInsert.push({
          id: newId(),
          name: e.name,
          ats: e.ats,
          boardSlug: e.slug,
          isStaffing: e.staffing,
          enabled: true,
        });
      } else if (row.name !== e.name || row.isStaffing !== e.staffing || row.boardSlug !== e.slug) {
        await tx
          .update(companies)
          .set({ name: e.name, isStaffing: e.staffing, boardSlug: e.slug, updatedAt: new Date() })
          .where(eq(companies.id, row.id));
        updated++;
      }
    }
    for (let i = 0; i < toInsert.length; i += 500) {
      await tx
        .insert(companies)
        .values(toInsert.slice(i, i + 500))
        .onConflictDoNothing({ target: [companies.ats, companies.boardSlug] });
    }
    return { inserted: toInsert.length, updated, total: seed.length };
  });
}
