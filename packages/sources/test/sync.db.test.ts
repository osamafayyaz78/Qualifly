/**
 * crawlBoard against a real Postgres (TEST_DATABASE_URL), with fixture-backed fetch and a fixed clock.
 * Each file uses its own throwaway database.
 */
import { type ATS, newId } from "@qualifly/core";
import {
  and,
  asc,
  companies,
  type Db,
  eq,
  postingEvents,
  postingQuestions,
  postings,
  questions,
} from "@qualifly/db";
import { type BlobStore, createFakeBlobStore, createFakeSettings } from "@qualifly/platform";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CrawlDeps, crawlBoard } from "../src/crawl";
import { runRetention } from "../src/retention";
import type { Company } from "../src/types";
import {
  createTempDatabase,
  fixture,
  type Route,
  routedFetch,
  silentLog,
  testDbUrl,
  testHttp,
} from "./helpers";

const GH = "boards-api.greenhouse.io/v1/boards";
const ENG = "7984527003"; // Senior Software Engineer, Agentic AI (core IT)
const SA = "7677578003"; // Solutions Architect (adjacent IT)

type GhBoard = { jobs: { id: number; title: string; content: string }[] };
const pulumi = (): GhBoard => JSON.parse(fixture("greenhouse-board-pulumicorporation.json"));
const board = (edit: (b: GhBoard) => void = () => {}) => {
  const b = pulumi();
  edit(b);
  return JSON.stringify(b);
};
const day = (d: string) => new Date(`${d}T01:17:00.000Z`);

describe.skipIf(!testDbUrl)("crawlBoard sync (TEST_DATABASE_URL)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  beforeAll(async () => {
    temp = await createTempDatabase();
    db = temp.db;
  });
  afterAll(async () => temp?.drop());

  async function addCompany(ats: ATS, slug: string, name = "Pulumi"): Promise<Company> {
    const [c] = await db.insert(companies).values({ id: newId(), name, ats, boardSlug: slug }).returning();
    return c as Company;
  }
  const reload = async (id: string) =>
    (await db.select().from(companies).where(eq(companies.id, id)))[0] as Company;

  function deps(
    routes: Record<string, Route | (() => Route)>,
    now: Date,
    blobs: BlobStore = createFakeBlobStore(),
  ) {
    const fetchImpl = routedFetch(routes);
    const d: CrawlDeps = {
      db,
      blobs,
      settings: createFakeSettings(),
      log: silentLog,
      http: testHttp(fetchImpl),
      now: () => now,
    };
    return { deps: d, calls: fetchImpl.calls, blobs };
  }

  const postingOf = async (slug: string, externalJobId: string) =>
    (
      await db
        .select()
        .from(postings)
        .where(and(eq(postings.boardSlug, slug), eq(postings.externalJobId, externalJobId)))
    )[0];
  const eventsOf = async (postingId: string) =>
    db
      .select()
      .from(postingEvents)
      .where(eq(postingEvents.postingId, postingId))
      .orderBy(asc(postingEvents.occurredAt));

  it("opened → edited → first miss → closed → reopened", async () => {
    const slug = "pulumicorporation";
    let current = board();
    const routes = {
      [`${GH}/${slug}/jobs`]: () => current,
      [`${GH}/${slug}/jobs/${ENG}`]: fixture("greenhouse-job-7984527003-questions.json"),
      // SA's question form is missing: a failed question fetch never fails the board.
    };
    let company = await addCompany("greenhouse", slug);

    // Run 1 (Wednesday): both IT jobs open, sales and marketing jobs are not stored.
    const r1 = await crawlBoard(deps(routes, day("2026-12-16")).deps, company);
    expect(r1.status).toBe("ok");
    expect(r1.counts).toMatchObject({
      jobsSeen: 4,
      nonIt: 2,
      opened: 2,
      edited: 0,
      closed: 0,
      questionsFetched: 1,
      questionFailures: 1,
    });
    const eng1 = await postingOf(slug, ENG);
    expect(eng1).toMatchObject({
      title: "Senior Software Engineer, Agentic AI",
      itTrack: "software_general",
      remote: true,
      location: "PST / Remote",
      department: "Engineering",
      employmentType: null,
      normalizationStatus: "pending",
      firstSeenAt: day("2026-12-16"),
      closedAt: null,
    });
    expect(eng1?.urlSlug).toBe(`pulumi/senior-software-engineer-agentic-ai-${eng1?.shortId}`);
    expect(eng1?.descriptionText).not.toContain("<");
    expect((await postingOf(slug, SA))?.itTrack).toBe("solutions_engineering");
    expect(await postingOf(slug, "8037733003")).toBeUndefined();
    expect(await postingOf(slug, "8227083003")).toBeUndefined();
    expect((await eventsOf(eng1?.id as string)).map((e) => e.type)).toEqual(["opened"]);
    const pq = await db
      .select({
        label: questions.text,
        fieldType: questions.fieldType,
        required: postingQuestions.required,
        position: postingQuestions.position,
        options: questions.options,
        status: questions.status,
      })
      .from(postingQuestions)
      .innerJoin(questions, eq(questions.id, postingQuestions.questionId))
      .where(eq(postingQuestions.postingId, eng1?.id as string))
      .orderBy(asc(postingQuestions.position));
    expect(pq).toHaveLength(4);
    expect(pq[2]?.options).toHaveLength(51);
    expect(pq[3]).toMatchObject({
      fieldType: "single_select",
      options: [{ label: "Yes" }, { label: "No" }],
      status: "pending",
    });
    company = await reload(company.id);
    expect(company).toMatchObject({
      lastSuccessAt: day("2026-12-16"),
      consecutiveFailures: 0,
      lastError: null,
    });

    // Classification would set this; an edit must re-queue it.
    await db
      .update(postings)
      .set({ normalizationStatus: "done" })
      .where(eq(postings.id, eng1?.id as string));

    // Run 2: the description changes.
    current = board((b) => {
      const j = b.jobs.find((x) => String(x.id) === ENG);
      if (j) j.content += "&lt;p&gt;We now also use Rust.&lt;/p&gt;";
    });
    const r2 = await crawlBoard(deps(routes, day("2026-12-17")).deps, company);
    expect(r2.counts).toMatchObject({
      opened: 0,
      edited: 1,
      closed: 0,
      questionsFetched: 1,
      questionFailures: 0,
    });
    const eng2 = await postingOf(slug, ENG);
    expect(eng2).toMatchObject({
      normalizationStatus: "pending",
      lastChangedAt: day("2026-12-17"),
      lastSeenAt: day("2026-12-17"),
      firstSeenAt: day("2026-12-16"),
      urlSlug: eng1?.urlSlug,
      shortId: eng1?.shortId,
    });
    expect(eng2?.descriptionText).toContain("We now also use Rust.");
    expect(eng2?.contentHash).not.toBe(eng1?.contentHash);
    const ev2 = await eventsOf(eng1?.id as string);
    expect(ev2.map((e) => [e.type, e.details])).toEqual([
      ["opened", null],
      ["edited", { changed: ["descriptionText"] }],
    ]);
    // SA unchanged: only last_seen_at moves.
    expect(await postingOf(slug, SA)).toMatchObject({
      lastSeenAt: day("2026-12-17"),
      lastChangedAt: day("2026-12-16"),
    });
    const edited = board((b) => {
      const j = b.jobs.find((x) => String(x.id) === ENG);
      if (j) j.content += "&lt;p&gt;We now also use Rust.&lt;/p&gt;";
    });

    // Run 3: the engineering job is missing once: nothing happens.
    current = board((b) => {
      b.jobs = b.jobs.filter((x) => String(x.id) !== ENG);
    });
    const r3 = await crawlBoard(deps(routes, day("2026-12-18")).deps, await reload(company.id));
    expect(r3.counts).toMatchObject({ opened: 0, edited: 0, closed: 0, reopened: 0 });
    expect((await postingOf(slug, ENG))?.closedAt).toBeNull();

    // Run 4: missing from a second successful fetch in a row: closed.
    const r4 = await crawlBoard(deps(routes, day("2026-12-19")).deps, await reload(company.id));
    expect(r4.counts).toMatchObject({ closed: 1 });
    expect((await postingOf(slug, ENG))?.closedAt).toEqual(day("2026-12-19"));
    expect((await postingOf(slug, SA))?.closedAt).toBeNull();

    // Run 5: it comes back unchanged: reopened, no separate edited event.
    current = edited;
    const r5 = await crawlBoard(deps(routes, day("2026-12-20")).deps, await reload(company.id));
    expect(r5.counts).toMatchObject({ reopened: 1, edited: 0, opened: 0, closed: 0 });
    const eng5 = await postingOf(slug, ENG);
    expect(eng5).toMatchObject({
      closedAt: null,
      lastSeenAt: day("2026-12-20"),
      lastChangedAt: day("2026-12-17"),
    });
    expect((await eventsOf(eng1?.id as string)).map((e) => [e.type, e.details])).toEqual([
      ["opened", null],
      ["edited", { changed: ["descriptionText"] }],
      ["closed", { reason: "not_listed" }],
      ["reopened", null],
    ]);
  });

  it("reopens a posting after retention with its description restored and re-queued", async () => {
    const slug = "pulumi-retention";
    const withoutEng = board((b) => {
      b.jobs = b.jobs.filter((j) => String(j.id) !== ENG);
    });
    let current = board();
    const routes = {
      [`${GH}/${slug}/jobs`]: () => current,
      [`${GH}/${slug}/jobs/${ENG}`]: fixture("greenhouse-job-7984527003-questions.json"),
    };
    let company = await addCompany("greenhouse", slug);
    await crawlBoard(deps(routes, day("2026-08-01")).deps, company);
    current = withoutEng;
    for (const d of ["2026-08-02", "2026-08-03"]) {
      company = await reload(company.id);
      await crawlBoard(deps(routes, day(d)).deps, company);
    }
    const closed = await postingOf(slug, ENG);
    expect(closed?.closedAt).toEqual(day("2026-08-03"));
    // Mark it as already classified, then let retention clear the description (closed > 90 days).
    await db
      .update(postings)
      .set({ normalizationStatus: "done" })
      .where(eq(postings.id, closed?.id as string));
    await runRetention(db, day("2026-12-16"));
    expect((await postingOf(slug, ENG))?.descriptionText).toBeNull();

    current = board();
    company = await reload(company.id);
    const r = await crawlBoard(deps(routes, day("2026-12-16")).deps, company);
    expect(r.counts.reopened).toBe(1);
    const reopened = await postingOf(slug, ENG);
    expect(reopened?.closedAt).toBeNull();
    expect(reopened?.descriptionText).toContain("autonomous infrastructure engineering agent");
    expect(reopened?.normalizationStatus).toBe("pending");
    const events = await eventsOf(reopened?.id as string);
    expect(events.map((e) => e.type)).toEqual(["opened", "closed", "reopened"]);
    // Same content as before closing: no fields reported as changed.
    expect(events[2]?.details).toBeNull();
  });

  it("does not see normalization's description requirements as an edit, and heals a hash that counted them (D48)", async () => {
    const slug = "normalized";
    const company = await addCompany("greenhouse", slug);
    const routes = {
      [`${GH}/${slug}/jobs`]: board(),
      [`${GH}/${slug}/jobs/${ENG}`]: fixture("greenhouse-job-7984527003-questions.json"),
    };
    await crawlBoard(deps(routes, day("2026-12-01")).deps, company);
    const before = await postingOf(slug, ENG);
    if (!before) throw new Error("posting missing");
    expect(before.contentHash).toBeTruthy();
    const formLinks = await db.$count(postingQuestions, eq(postingQuestions.postingId, before.id));

    // What normalization does: link a description requirement and mark the posting done.
    const reqId = newId();
    await db.insert(questions).values({
      id: reqId,
      textHash: `desc-${reqId}`,
      text: "5+ years of experience.",
      source: "description",
      fieldType: null,
      options: null,
      status: "classified",
      taxonomyVersion: "v1",
    });
    await db
      .insert(postingQuestions)
      .values({ postingId: before.id, questionId: reqId, required: true, position: 0 });
    await db.update(postings).set({ normalizationStatus: "done" }).where(eq(postings.id, before.id));

    const second = deps(routes, day("2026-12-02"));
    await crawlBoard(second.deps, await reload(company.id));
    let now = await postingOf(slug, ENG);
    expect(now).toMatchObject({ normalizationStatus: "done", contentHash: before.contentHash });
    expect((await eventsOf(before.id)).map((e) => e.type)).toEqual(["opened"]);
    expect(second.calls.some((c) => JSON.stringify(c).includes(`/jobs/${ENG}`))).toBe(false); // no refetch

    // A hash stored before the fix is corrected without an event or a re-queue.
    await db.update(postings).set({ contentHash: "stale" }).where(eq(postings.id, before.id));
    await crawlBoard(deps(routes, day("2026-12-03")).deps, await reload(company.id));
    now = await postingOf(slug, ENG);
    expect(now).toMatchObject({ normalizationStatus: "done", contentHash: before.contentHash });
    expect((await eventsOf(before.id)).map((e) => e.type)).toEqual(["opened"]);
    expect(await db.$count(postingQuestions, eq(postingQuestions.postingId, before.id))).toBe(formLinks + 1);
  });

  it("does not count a failed day as a miss", async () => {
    const slug = "pulumi-flaky";
    const withoutEng = board((b) => {
      b.jobs = b.jobs.filter((j) => String(j.id) !== ENG);
    });
    let current: Route = board();
    const routes = {
      [`${GH}/${slug}/jobs`]: () => current,
      [`${GH}/${slug}/jobs/${ENG}`]: fixture("greenhouse-job-7984527003-questions.json"),
    };
    let company = await addCompany("greenhouse", slug);
    await crawlBoard(deps(routes, day("2026-12-14")).deps, company);
    // Day 2: the board is down.
    current = { status: 500, body: "down" };
    company = await reload(company.id);
    expect((await crawlBoard(deps(routes, day("2026-12-15")).deps, company)).status).toBe("failed");
    // Day 3: back, without the job. That is the first successful miss, so the job stays open.
    current = withoutEng;
    company = await reload(company.id);
    await crawlBoard(deps(routes, day("2026-12-16")).deps, company);
    expect((await postingOf(slug, ENG))?.closedAt).toBeNull();
    // Day 4: second successful miss in a row closes it.
    company = await reload(company.id);
    await crawlBoard(deps(routes, day("2026-12-17")).deps, company);
    expect((await postingOf(slug, ENG))?.closedAt).toEqual(day("2026-12-17"));
  });

  it("writes jobs.json.gz and questions.json.gz that gunzip back to the original bodies", async () => {
    const slug = "pulumi-snapshots";
    const company = await addCompany("greenhouse", slug);
    const { deps: d, blobs } = deps(
      {
        [`${GH}/${slug}/jobs`]: fixture("greenhouse-board-pulumicorporation.json"),
        [`${GH}/${slug}/jobs/${ENG}`]: fixture("greenhouse-job-7984527003-questions.json"),
      },
      day("2026-12-16"),
    );
    const out = await crawlBoard(d, company);
    expect(out.counts).toMatchObject({ snapshotsWritten: 2, snapshotFailures: 0 });
    const keys = (blobs as ReturnType<typeof createFakeBlobStore>).keys().sort();
    expect(keys).toEqual([
      `raw/greenhouse/${slug}/2026-12-16/jobs.json.gz`,
      `raw/greenhouse/${slug}/2026-12-16/questions.json.gz`,
    ]);
    const text = async (k: string) => new TextDecoder().decode((await blobs.get(k)) as Uint8Array);
    expect(await text(keys[0] as string)).toBe(fixture("greenhouse-board-pulumicorporation.json"));
    const q = JSON.parse(await text(keys[1] as string));
    expect(Object.keys(q)).toEqual([ENG]);
    expect(q[ENG]).toEqual(JSON.parse(fixture("greenhouse-job-7984527003-questions.json")));
  });

  it("keeps crawling when R2 is unavailable, counting snapshot failures", async () => {
    const slug = "pulumi-no-r2";
    const company = await addCompany("greenhouse", slug);
    const broken: BlobStore = {
      put: async () => {
        throw new Error("R2 down");
      },
      get: async () => null,
      delete: async () => {},
    };
    const { deps: d } = deps(
      { [`${GH}/${slug}/jobs`]: fixture("greenhouse-board-pulumicorporation.json") },
      day("2026-12-16"),
      broken,
    );
    const out = await crawlBoard(d, company);
    expect(out.status).toBe("ok");
    expect(out.counts).toMatchObject({ opened: 2, snapshotsWritten: 0, snapshotFailures: 1 });
  });

  it("dedupes questions across postings and replaces a posting's set when its form changes", async () => {
    const slug = "pulumi-questions";
    const company = await addCompany("greenhouse", slug);
    const london = JSON.parse(fixture("greenhouse-job-8037733003-questions.json"));
    let saForm = JSON.stringify(london);
    const routes = {
      [`${GH}/${slug}/jobs`]: fixture("greenhouse-board-pulumicorporation.json"),
      [`${GH}/${slug}/jobs/${ENG}`]: fixture("greenhouse-job-7984527003-questions.json"),
      [`${GH}/${slug}/jobs/${SA}`]: () => saForm,
    };
    const before = (await db.select({ id: questions.id }).from(questions)).length;
    await crawlBoard(deps(routes, day("2026-12-16")).deps, company);
    const eng = await postingOf(slug, ENG);
    const sa = await postingOf(slug, SA);
    const count = async (postingId: string) =>
      (await db.select().from(postingQuestions).where(eq(postingQuestions.postingId, postingId))).length;
    expect(await count(eng?.id as string)).toBe(4);
    expect(await count(sa?.id as string)).toBe(3);
    // LinkedIn and GitHub are shared; new rows only for what this test introduced (other tests may share some).
    const linkedIn = await db.select().from(questions).where(eq(questions.text, "LinkedIn Profile"));
    expect(linkedIn).toHaveLength(1);
    const added = (await db.select({ id: questions.id }).from(questions)).length - before;
    expect(added).toBeLessThanOrEqual(5);

    // The SA form gains an option: on a recheck run the set changes, so the posting is edited.
    const q = london.questions.find((x: { label: string }) =>
      x.label.startsWith("Where do you currently reside"),
    );
    q.fields[0].values.push({ label: "Prefer not to say", value: 9 });
    saForm = JSON.stringify(london);
    const r2 = await crawlBoard(deps(routes, day("2026-12-17")).deps, await reload(company.id), {
      recheckQuestions: true,
    });
    expect(r2.counts).toMatchObject({ questionsFetched: 2, edited: 1 });
    const saEvents = await eventsOf(sa?.id as string);
    expect(saEvents.at(-1)).toMatchObject({ type: "edited", details: { changed: ["questions"] } });
    expect(await count(sa?.id as string)).toBe(3);
    const opts = await db
      .select({ options: questions.options })
      .from(postingQuestions)
      .innerJoin(questions, eq(questions.id, postingQuestions.questionId))
      .where(and(eq(postingQuestions.postingId, sa?.id as string), eq(postingQuestions.position, 2)));
    expect(opts[0]?.options).toHaveLength(4);
    // ENG's form did not change: no event for it.
    expect((await eventsOf(eng?.id as string)).map((e) => e.type)).toEqual(["opened"]);
  });

  it("closes a posting retitled out of IT", async () => {
    const slug = "pulumi-retitle";
    const company = await addCompany("greenhouse", slug);
    let current = fixture("greenhouse-board-pulumicorporation.json");
    const routes = { [`${GH}/${slug}/jobs`]: () => current };
    await crawlBoard(deps(routes, day("2026-12-16")).deps, company);
    current = board((b) => {
      const j = b.jobs.find((x) => String(x.id) === ENG);
      if (j) j.title = "Senior Account Executive";
    });
    const r2 = await crawlBoard(deps(routes, day("2026-12-17")).deps, await reload(company.id));
    expect(r2.counts).toMatchObject({ closed: 1, nonIt: 3, edited: 0 });
    const eng = await postingOf(slug, ENG);
    expect(eng?.closedAt).toEqual(day("2026-12-17"));
    expect(eng?.title).toBe("Senior Software Engineer, Agentic AI"); // never deleted or rewritten
    expect((await eventsOf(eng?.id as string)).at(-1)).toMatchObject({
      type: "closed",
      details: { reason: "retitled_out_of_it", title: "Senior Account Executive" },
    });
  });

  it("counts failures, changes no posting, and disables the board on the 7th failure in a row", async () => {
    const slug = "pulumi-failing";
    const company = await addCompany("greenhouse", slug);
    await crawlBoard(
      deps({ [`${GH}/${slug}/jobs`]: fixture("greenhouse-board-pulumicorporation.json") }, day("2026-12-01"))
        .deps,
      company,
    );
    const snapshot = async () =>
      db.select().from(postings).where(eq(postings.boardSlug, slug)).orderBy(asc(postings.id));
    const before = await snapshot();
    expect(before).toHaveLength(2);

    const failing = { [`${GH}/${slug}/jobs`]: { status: 500, body: "oops" } };
    for (let i = 1; i <= 7; i++) {
      const { deps: d, calls } = deps(failing, day(`2026-12-0${i + 1}`));
      const out = await crawlBoard(d, await reload(company.id));
      expect(out.status).toBe("failed");
      expect(out.error).toMatch(/^http 500: HTTP 500 from boards-api\.greenhouse\.io/);
      expect(calls).toHaveLength(4); // 3 retries
      expect(out.disabledNow).toBe(i === 7);
      const c = await reload(company.id);
      expect(c).toMatchObject({ consecutiveFailures: i, enabled: i < 7, lastSuccessAt: day("2026-12-01") });
      expect(c.lastFetchedAt).toEqual(day(`2026-12-0${i + 1}`));
      expect(c.lastError?.length).toBeLessThanOrEqual(200);
    }
    expect(await snapshot()).toEqual(before);
    expect(await db.select().from(postingEvents).where(eq(postingEvents.type, "closed"))).not.toContainEqual(
      expect.objectContaining({ postingId: before[0]?.id }),
    );

    // An 8th failure (e.g. a manual run) does not report it as newly disabled again.
    const eighth = await crawlBoard(deps(failing, day("2026-12-09")).deps, await reload(company.id));
    expect(eighth.disabledNow).toBe(false);
  });

  it("fails a board when more than half of its jobs are invalid, and succeeds on an empty board", async () => {
    const slug = "mostly-invalid";
    const company = await addCompany("greenhouse", slug, "Mostly Invalid");
    const body = JSON.stringify({
      jobs: [
        { id: 1, title: "Backend Engineer", absolute_url: "https://x.io/1" },
        { id: 2, title: "Frontend Engineer", absolute_url: "ftp://x.io/2" },
        { id: 3, title: "QA Engineer", absolute_url: "not a url" },
      ],
    });
    const out = await crawlBoard(deps({ [`${GH}/${slug}/jobs`]: body }, day("2026-12-16")).deps, company);
    expect(out).toMatchObject({ status: "failed", counts: { invalid: 2 } });
    expect(out.error).toMatch(/^invalid: 2 of 3 jobs/);
    expect(await db.select().from(postings).where(eq(postings.boardSlug, slug))).toEqual([]);

    const empty = await crawlBoard(
      deps({ [`${GH}/${slug}/jobs`]: '{"jobs":[]}' }, day("2026-12-17")).deps,
      await reload(company.id),
    );
    expect(empty.status).toBe("ok");
    expect(await reload(company.id)).toMatchObject({
      consecutiveFailures: 0,
      lastError: null,
      lastSuccessAt: day("2026-12-17"),
    });
  });

  it("crawls Lever, Ashby and Workable boards into postings", async () => {
    const routes = {
      "api.lever.co/v0/postings/arvor-insurance": fixture("lever-board-arvor-insurance.json"),
      "api.ashbyhq.com/posting-api/job-board/alterion": fixture("ashby-board-alterion.json"),
      "apply.workable.com/api/v1/widget/accounts/awesomemotive": fixture("workable-board-awesomemotive.json"),
    };
    const lever = await crawlBoard(
      deps(routes, day("2026-12-16")).deps,
      await addCompany("lever", "arvor-insurance", "Arvor"),
    );
    expect(lever.counts).toMatchObject({ jobsSeen: 3, nonIt: 3, opened: 0 });
    const ashby = await crawlBoard(
      deps(routes, day("2026-12-16")).deps,
      await addCompany("ashby", "alterion", "Alterion"),
    );
    // "Forward Deployment Engineer" matches no track in the prototype filter (parity), so it is not stored.
    expect(ashby.counts).toMatchObject({ jobsSeen: 4, nonIt: 1, opened: 3, questionsFetched: 0 });
    expect(await postingOf("alterion", "705273d6-86fd-470c-bf7e-5c5fe04b7c5f")).toMatchObject({
      itTrack: "software_general",
      remote: false,
      employmentType: "full_time",
      department: "Engineering",
    });
    expect(await postingOf("alterion", "49abd3ca-06cd-4d97-af1b-1a0b6afaadbf")).toMatchObject({
      itTrack: "product_management",
    });
    const wk = await crawlBoard(
      deps(routes, day("2026-12-16")).deps,
      await addCompany("workable", "awesomemotive", "Awesome Motive"),
    );
    expect(wk.counts).toMatchObject({ jobsSeen: 1, opened: 1 });
    expect(await postingOf("awesomemotive", "EAE33061D1")).toMatchObject({
      itTrack: "ml_ai",
      location: "Brazil / India / Miami Beach, Florida, United States",
      urlSlug: expect.stringMatching(/^awesome-motive\/ai-engineer-[a-z2-9]{8}$/),
    });
  });
});
