/**
 * Runs against a real, throwaway Postgres given by TEST_DATABASE_URL (a container in CI).
 * Skipped when the variable is not set, so unit-test runs need no database.
 */
import { newId, newShortId } from "@qualifly/core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companies, createNodeDb, type NodeDb, postings, settings, users } from "./index";
import { findSkippedMigrations, runMigrations } from "./migrate";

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

  it("has the Spec 01 ingestion columns", async () => {
    const raw = postgres(url as string, { max: 1 });
    const rows = await raw<
      { table_name: string; column_name: string; data_type: string; is_nullable: string }[]
    >`
      select table_name, column_name, data_type, is_nullable from information_schema.columns
      where table_schema = 'public' and (table_name, column_name) in
        (('postings', 'department'), ('postings', 'employment_type'), ('questions', 'field_type'), ('questions', 'options'))
      order by table_name, column_name`;
    await raw.end();
    expect(rows.map((r) => [r.table_name, r.column_name, r.data_type, r.is_nullable])).toEqual([
      ["postings", "department", "text", "YES"],
      ["postings", "employment_type", "text", "YES"],
      ["questions", "field_type", "text", "YES"],
      ["questions", "options", "jsonb", "YES"],
    ]);
  });

  it("has the Spec 02 normalization columns, and questions.condition is gone", async () => {
    const raw = postgres(url as string, { max: 1 });
    const rows = await raw<
      {
        table_name: string;
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    >`
      select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'public' and (table_name, column_name) in
        (('questions', 'conditions'), ('questions', 'method'), ('questions', 'attempts'), ('questions', 'last_error'),
         ('questions', 'condition'), ('postings', 'language'), ('postings', 'normalization_attempts'), ('postings', 'normalization_attempted_at'),
         ('llm_usage', 'cache_write_tokens'), ('llm_usage', 'cache_read_tokens'))
      order by table_name, column_name`;
    await raw.end();
    expect(
      rows.map((r) => [r.table_name, r.column_name, r.data_type, r.is_nullable, r.column_default]),
    ).toEqual([
      ["llm_usage", "cache_read_tokens", "integer", "NO", "0"],
      ["llm_usage", "cache_write_tokens", "integer", "NO", "0"],
      ["postings", "language", "text", "YES", null],
      ["postings", "normalization_attempted_at", "timestamp with time zone", "YES", null],
      ["postings", "normalization_attempts", "integer", "NO", "0"],
      ["questions", "attempts", "integer", "NO", "0"],
      ["questions", "conditions", "jsonb", "YES", null],
      ["questions", "last_error", "text", "YES", null],
      ["questions", "method", "text", "YES", null],
    ]);
  });

  it("seeds settings defaults", async () => {
    const rows = await conn.db.select().from(settings);
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(map["llm.monthly_cap_usd"]).toBe(8); // lowered from 10 by D36
    expect(map["llm.paused"]).toBe(false);
    expect(map["llm.confidence_threshold"]).toBe(0.55);
    expect(map["sources.greenhouse.enabled"]).toBe(true);
    expect(map["llm.concurrency"]).toBe(8);
    expect(map["normalize.max_minutes"]).toBe(45);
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

describe("findSkippedMigrations (the migration-order guard)", () => {
  const m = (when: number, hash: string) => ({ folderMillis: when, hash });
  const a = (when: number, hash: string) => ({ createdAt: when, hash });

  it("finds nothing on a fresh database", () => {
    expect(findSkippedMigrations([m(1, "a"), m(2, "b")], [])).toEqual([]);
  });

  it("finds nothing when only newer migrations are pending", () => {
    expect(findSkippedMigrations([m(1, "a"), m(2, "b"), m(3, "c")], [a(1, "a"), a(2, "b")])).toEqual([]);
  });

  it("flags an older migration that merged after a newer one was applied", () => {
    // Spec 02's T3 deployed first; Spec 01's T2 arrives later and drizzle would skip it.
    const skipped = findSkippedMigrations([m(1, "a"), m(2, "late"), m(3, "c")], [a(1, "a"), a(3, "c")]);
    expect(skipped).toEqual([m(2, "late")]);
  });

  it("flags an applied migration whose file was edited", () => {
    expect(findSkippedMigrations([m(1, "edited")], [a(1, "original")])).toEqual([m(1, "edited")]);
  });
});
