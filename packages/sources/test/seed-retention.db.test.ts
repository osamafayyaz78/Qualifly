import { newId, newShortId } from "@qualifly/core";
import { companies, type Db, eq, postings } from "@qualifly/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/retention";
import { parseSeed, SEED_COMPANIES, type SeedEntry, seedCompanies } from "../src/seed";
import { createTempDatabase, testDbUrl } from "./helpers";

describe("seed file", () => {
  it("has 578 valid boards with no duplicates", () => {
    const seed = parseSeed(SEED_COMPANIES);
    expect(seed).toHaveLength(578);
    const by = (ats: string) => seed.filter((e) => e.ats === ats).length;
    expect({
      greenhouse: by("greenhouse"),
      ashby: by("ashby"),
      workable: by("workable"),
      lever: by("lever"),
    }).toEqual({
      greenhouse: 235,
      ashby: 223,
      workable: 63,
      lever: 57,
    });
    expect(seed.filter((e) => e.staffing)).toHaveLength(32);
    expect(seed.some((e) => e.ats === "greenhouse" && e.slug === "xai")).toBe(false);
  });

  it("rejects duplicate (ats, slug) pairs, case-insensitively, and invalid entries", () => {
    const e: SeedEntry = { name: "A", ats: "lever", slug: "acme", staffing: false, source: "test" };
    expect(() => parseSeed([e, { ...e, slug: "ACME" }])).toThrow(/duplicate boards: lever:acme/);
    expect(() => parseSeed([{ ...e, ats: "smartrecruiters" }])).toThrow();
    expect(() => parseSeed([{ ...e, name: "" }])).toThrow();
  });
});

describe.skipIf(!testDbUrl)("seedCompanies and runRetention (TEST_DATABASE_URL)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  beforeAll(async () => {
    temp = await createTempDatabase();
    db = temp.db;
  });
  afterAll(async () => temp?.drop());

  it("loads all 578 boards on an empty database, then is idempotent", async () => {
    expect(await seedCompanies(db)).toEqual({ inserted: 578, updated: 0, total: 578 });
    expect(await seedCompanies(db)).toEqual({ inserted: 0, updated: 0, total: 578 });
    const rows = await db.select().from(companies);
    expect(rows).toHaveLength(578);
    expect(rows.every((r) => r.enabled)).toBe(true);
    // Slugs are stored as the ATS spells them (five Ashby boards use mixed case).
    expect(rows.filter((r) => r.boardSlug !== r.boardSlug.toLowerCase())).toHaveLength(5);
    expect(rows.filter((r) => r.isStaffing)).toHaveLength(32);
    expect(rows.find((r) => r.boardSlug === "AgentMail")?.ats).toBe("ashby");
  });

  it("updates name and staffing, never changes enabled, never deletes", async () => {
    const [target] = await db.select().from(companies).where(eq(companies.boardSlug, "1password"));
    await db
      .update(companies)
      .set({ enabled: false })
      .where(eq(companies.id, target?.id as string));
    const entries = (SEED_COMPANIES as SeedEntry[])
      .filter((e) => e.slug !== "7shifts")
      .map((e) => (e.slug === "1password" ? { ...e, name: "1Password Inc.", staffing: true } : e));
    expect(await seedCompanies(db, entries)).toEqual({ inserted: 0, updated: 1, total: 577 });
    const [after] = await db
      .select()
      .from(companies)
      .where(eq(companies.id, target?.id as string));
    expect(after).toMatchObject({ name: "1Password Inc.", isStaffing: true, enabled: false });
    expect(await db.select().from(companies)).toHaveLength(578);
  });

  it("stores slugs as the ATS spells them and matches them case-insensitively", async () => {
    const [mixed] = await db.select().from(companies).where(eq(companies.boardSlug, "AgentMail"));
    expect(mixed?.ats).toBe("ashby");
    const entries = (SEED_COMPANIES as SeedEntry[]).map((e) =>
      e.slug === "AgentMail" ? { ...e, slug: "agentmail" } : e,
    );
    const res = await seedCompanies(db, entries);
    expect(res.inserted).toBe(0);
    const [after] = await db
      .select()
      .from(companies)
      .where(eq(companies.id, mixed?.id as string));
    expect(after?.boardSlug).toBe("agentmail");
    // Put the original spelling back for the other tests.
    await seedCompanies(db);
    const [restored] = await db
      .select()
      .from(companies)
      .where(eq(companies.id, mixed?.id as string));
    expect(restored?.boardSlug).toBe("AgentMail");
  });

  it("writes nothing when the file has a duplicate", async () => {
    const extra: SeedEntry = {
      name: "New Co",
      ats: "lever",
      slug: "new-co",
      staffing: false,
      source: "test",
    };
    await expect(seedCompanies(db, [extra, { ...extra, slug: "New-Co" }])).rejects.toThrow(/duplicate/);
    expect(await db.select().from(companies).where(eq(companies.boardSlug, "new-co"))).toEqual([]);
  });

  it("clears descriptions of postings closed more than 90 days ago, and nothing else", async () => {
    const [company] = await db.select().from(companies).limit(1);
    const now = new Date("2026-12-18T02:00:00Z");
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
    const insert = async (closedAt: Date | null, descriptionText: string | null) => {
      const id = newId();
      const shortId = newShortId();
      await db.insert(postings).values({
        id,
        companyId: company?.id as string,
        ats: company?.ats ?? "greenhouse",
        boardSlug: company?.boardSlug ?? "x",
        externalJobId: id,
        title: "Backend Engineer",
        itTrack: "backend",
        applyUrl: "https://x.io/a",
        jobUrl: "https://x.io/j",
        descriptionText,
        contentHash: "h",
        shortId,
        urlSlug: `x/backend-engineer-${shortId}`,
        firstSeenAt: daysAgo(200),
        lastSeenAt: daysAgo(100),
        lastChangedAt: daysAgo(150),
        closedAt,
      });
      return id;
    };
    const old = await insert(daysAgo(91), "old text");
    const recent = await insert(daysAgo(89), "recent text");
    const open = await insert(null, "open text");
    const alreadyNull = await insert(daysAgo(120), null);

    expect(await runRetention(db, now)).toEqual({ descriptionsCleared: 1 });
    const get = async (id: string) => (await db.select().from(postings).where(eq(postings.id, id)))[0];
    expect(await get(old)).toMatchObject({
      descriptionText: null,
      title: "Backend Engineer",
      closedAt: daysAgo(91),
    });
    expect((await get(recent))?.descriptionText).toBe("recent text");
    expect((await get(open))?.descriptionText).toBe("open text");
    expect(await get(alreadyNull)).toBeDefined();
    expect(await runRetention(db, now)).toEqual({ descriptionsCleared: 0 });
  });
});
