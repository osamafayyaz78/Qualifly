/**
 * Runs against a real, throwaway Postgres given by TEST_DATABASE_URL (a container in CI).
 * Skipped when the variable is not set, so unit-test runs need no database.
 */
import { newId, newShortId } from "@qualifly/core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companies, createNodeDb, type NodeDb, postings, settings, users } from "./index";
import { runMigrations } from "./migrate";

const url = process.env.TEST_DATABASE_URL;

const EXPECTED_TABLES = [
  "answer_profiles",
  "checks",
  "companies",
  "inbound_emails",
  "job_runs",
  "llm_usage",
  "posting_events",
  "posting_questions",
  "postings",
  "questions",
  "rejections",
  "settings",
  "users",
];

describe.skipIf(!url)("database (TEST_DATABASE_URL)", () => {
  let conn: NodeDb;

  beforeAll(async () => {
    await runMigrations(url as string);
    await runMigrations(url as string); // idempotent: second run applies nothing
    conn = createNodeDb(url as string);
  });
  afterAll(async () => conn?.close());

  it("creates every table in Spec 00 §6.2", async () => {
    const raw = postgres(url as string, { max: 1 });
    const rows = await raw<{ table_name: string }[]>`
      select table_name from information_schema.tables where table_schema = 'public' order by table_name`;
    await raw.end();
    const names = rows.map((r) => r.table_name);
    for (const t of EXPECTED_TABLES) expect(names).toContain(t);
  });

  it("seeds settings defaults", async () => {
    const rows = await conn.db.select().from(settings);
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(map["llm.monthly_cap_usd"]).toBe(10);
    expect(map["llm.paused"]).toBe(false);
    expect(map["llm.confidence_threshold"]).toBe(0.7);
    expect(map["sources.greenhouse.enabled"]).toBe(true);
  });

  it("rejects duplicate companies and postings by identity", async () => {
    const companyId = newId();
    const slug = `test-${newShortId()}`;
    await conn.db
      .insert(companies)
      .values({ id: companyId, name: "Test Co", ats: "greenhouse", boardSlug: slug });
    await expect(
      conn.db.insert(companies).values({ id: newId(), name: "Dup", ats: "greenhouse", boardSlug: slug }),
    ).rejects.toThrow();

    const now = new Date();
    const posting = {
      companyId,
      ats: "greenhouse" as const,
      boardSlug: slug,
      externalJobId: "123",
      title: "Backend Engineer",
      itTrack: "backend" as const,
      applyUrl: "https://example.com/apply",
      jobUrl: "https://example.com/job",
      contentHash: "h",
      firstSeenAt: now,
      lastSeenAt: now,
      lastChangedAt: now,
    };
    const shortId = newShortId();
    await conn.db
      .insert(postings)
      .values({ ...posting, id: newId(), shortId, urlSlug: `test-co/backend-${shortId}` });
    const other = newShortId();
    await expect(
      conn.db.insert(postings).values({ ...posting, id: newId(), shortId: other, urlSlug: `x-${other}` }),
    ).rejects.toThrow();
  });

  it("treats emails case-insensitively", async () => {
    const email = `Osama.${newShortId()}@Example.com`;
    await conn.db.insert(users).values({ id: newId(), email });
    await expect(conn.db.insert(users).values({ id: newId(), email: email.toLowerCase() })).rejects.toThrow();
  });
});
