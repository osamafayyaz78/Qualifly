import { describe, expect, it } from "vitest";
import { CONNECTORS, parseGreenhouseQuestions } from "../src/connectors";
import { runContractCheck } from "../src/contract-check";
import { contentHash } from "../src/hash";
import type { SourceJob } from "../src/types";
import { fixture, routedFetch, testHttp } from "./helpers";

const GH = "boards-api.greenhouse.io/v1/boards";

function expectPlainText(job: SourceJob) {
  expect(job.descriptionText).toBeTruthy();
  expect(job.descriptionText).not.toMatch(/<\/?[a-z][a-z0-9]*[\s>/]/i);
  expect(job.descriptionText).not.toContain("&lt;");
  expect(job.descriptionText).not.toContain("&amp;");
  expect(job.descriptionText).not.toContain("&nbsp;");
}

describe("greenhouse connector", () => {
  const http = testHttp(
    routedFetch({
      [`${GH}/pulumicorporation/jobs`]: fixture("greenhouse-board-pulumicorporation.json"),
      [`${GH}/beamup/jobs`]: fixture("greenhouse-board-beamup.json"),
      [`${GH}/pulumicorporation/jobs/7984527003`]: fixture("greenhouse-job-7984527003-questions.json"),
      [`${GH}/pulumicorporation/jobs/8037733003`]: fixture("greenhouse-job-8037733003-questions.json"),
    }),
  );

  it("parses the Pulumi board", async () => {
    const res = await CONNECTORS.greenhouse.fetchBoard("pulumicorporation", http);
    expect(res.invalidJobs).toBe(0);
    expect(res.rawBody).toBe(fixture("greenhouse-board-pulumicorporation.json"));
    expect(res.jobs).toHaveLength(4);
    const eng = res.jobs.find((j) => j.externalJobId === "7984527003");
    expect(eng).toMatchObject({
      title: "Senior Software Engineer, Agentic AI",
      location: "PST / Remote",
      remote: true, // location "PST", office "Remote" (§7.4)
      department: "Engineering",
      employmentType: null,
      applyUrl: "https://job-boards.greenhouse.io/pulumicorporation/jobs/7984527003",
      jobUrl: "https://job-boards.greenhouse.io/pulumicorporation/jobs/7984527003",
      publishedAt: new Date("2026-09-02T22:22:28.000Z"),
    });
    expect(eng?.descriptionText).toMatch(/^We're building an autonomous infrastructure engineering agent/);
    for (const j of res.jobs) expectPlainText(j);
    const sa = res.jobs.find((j) => j.externalJobId === "7677578003");
    expect(sa).toMatchObject({
      title: "Solutions Architect",
      location: "San Francisco, CA / Remote",
      remote: true,
    });
    const ae = res.jobs.find((j) => j.externalJobId === "8037733003");
    expect(ae).toMatchObject({ location: "London / EMEA", remote: null, department: "Sales" });
  });

  it("parses the beamup board (three sales jobs)", async () => {
    const res = await CONNECTORS.greenhouse.fetchBoard("beamup", http);
    expect(res.jobs).toHaveLength(3);
    expect(res.invalidJobs).toBe(0);
    for (const j of res.jobs) expectPlainText(j);
  });

  it("stores exactly the 4 custom questions of Pulumi job 7984527003", async () => {
    const fetchQuestions = CONNECTORS.greenhouse.fetchQuestions;
    if (!fetchQuestions) throw new Error("greenhouse must fetch questions");
    const { questions, rawBody } = await fetchQuestions("pulumicorporation", "7984527003", http);
    expect(rawBody).toBe(fixture("greenhouse-job-7984527003-questions.json"));
    expect(questions).toHaveLength(4);
    expect(questions.map((q) => q.label)).toEqual([
      "LinkedIn Profile",
      "Github Profile, Personal Website or Blog",
      expect.stringMatching(
        /^Where do you currently reside\? Please select your current U\.S\. state of residence/,
      ),
      "Do you now or will you in the future require visa sponsorship to work in the US?",
    ]);
    expect(questions.map((q) => q.externalQuestionId)).toEqual([
      "question_32959492003",
      "question_32959493003",
      "question_35150276003",
      "question_32959495003",
    ]);
    expect(questions.map((q) => [q.fieldType, q.required, q.position])).toEqual([
      ["text", true, 0],
      ["text", false, 1],
      ["single_select", true, 2],
      ["single_select", true, 3],
    ]);
    expect(questions[0]?.options).toBeNull();
    expect(questions[2]?.options).toHaveLength(51);
    expect(questions[2]?.options?.[0]).toEqual({ label: "Alabama" });
    expect(questions[3]?.options).toEqual([{ label: "Yes" }, { label: "No" }]);
    const labels = questions.map((q) => q.label.toLowerCase());
    for (const standard of [
      "first name",
      "email",
      "phone",
      "resume/cv",
      "cover letter",
      "location",
      "latitude",
    ])
      expect(labels).not.toContain(standard);
  });

  it("stores the Greater London residence question of job 8037733003", async () => {
    const { questions } = await (
      CONNECTORS.greenhouse.fetchQuestions as NonNullable<typeof CONNECTORS.greenhouse.fetchQuestions>
    )("pulumicorporation", "8037733003", http);
    expect(questions).toHaveLength(3);
    expect(questions[2]?.options).toEqual([
      { label: "Greater London" },
      { label: "Elsewhere in the United Kingdom" },
      { label: "Outside the United Kingdom" },
    ]);
  });

  it("maps field types and skips standard, location, compliance and demographic questions", () => {
    const qs = parseGreenhouseQuestions({
      id: 1,
      questions: [
        { label: "Email", required: true, fields: [{ name: "email", type: "input_text", values: [] }] },
        { label: "Essay", required: false, fields: [{ name: "question_1", type: "textarea", values: [] }] },
        {
          label: "Tools",
          required: false,
          fields: [
            {
              name: "question_2",
              type: "multi_value_multi_select",
              values: [{ label: "Go" }, { label: "Rust" }],
            },
          ],
        },
        {
          label: "Portfolio",
          required: false,
          fields: [{ name: "question_3", type: "input_file", values: [] }],
        },
        { label: "Odd", required: true, fields: [{ name: "question_4", type: "input_hidden", values: [] }] },
        {
          label: "Not custom",
          required: true,
          fields: [{ name: "question_x", type: "input_text", values: [] }],
        },
      ],
      location_questions: [{ label: "Location", fields: [{ name: "location", type: "input_text" }] }],
      compliance: [{ type: "eeoc", questions: [{ label: "Gender" }] }],
      demographic_questions: { questions: [{ label: "Race" }] },
    });
    expect(qs.map((q) => [q.label, q.fieldType, q.position])).toEqual([
      ["Essay", "textarea", 0],
      ["Tools", "multi_select", 1],
      ["Portfolio", "file", 2],
      ["Odd", "other", 3],
    ]);
    expect(qs[1]?.options).toEqual([{ label: "Go" }, { label: "Rust" }]);
  });

  it("fails with kind schema on an unexpected shape, and json on a non-JSON body", async () => {
    const bad = testHttp(
      routedFetch({ [`${GH}/a/jobs`]: '{"jobs": [{"id": 1, "title": 7}]}', [`${GH}/b/jobs`]: "<html>" }),
    );
    await expect(CONNECTORS.greenhouse.fetchBoard("a", bad)).rejects.toMatchObject({ kind: "schema" });
    await expect(CONNECTORS.greenhouse.fetchBoard("b", bad)).rejects.toMatchObject({ kind: "json" });
  });

  it("counts invalid URLs and duplicate ids as invalid jobs, keeping the first", async () => {
    const body = JSON.stringify({
      jobs: [
        { id: 1, title: "Backend Engineer", absolute_url: "https://x.io/1" },
        { id: 1, title: "Backend Engineer (dup)", absolute_url: "https://x.io/1b" },
        { id: 2, title: "Frontend Engineer", absolute_url: "javascript:alert(1)" },
        { id: 3, title: "   ", absolute_url: "https://x.io/3" },
        { id: 4, title: "QA Engineer", absolute_url: null },
      ],
    });
    const res = await CONNECTORS.greenhouse.fetchBoard(
      "x",
      testHttp(routedFetch({ [`${GH}/x/jobs`]: body })),
    );
    expect(res.jobs.map((j) => j.title)).toEqual(["Backend Engineer"]);
    expect(res.invalidJobs).toBe(4);
  });

  it("uses metadata for remote and employment type when present", async () => {
    const body = JSON.stringify({
      jobs: [
        {
          id: 9,
          title: "SRE",
          absolute_url: "https://x.io/9",
          location: { name: "Remote - US" },
          metadata: [
            { name: "Location Type", value: "Hybrid" },
            { name: "Employment Type", value: "Contractor" },
          ],
        },
      ],
    });
    const res = await CONNECTORS.greenhouse.fetchBoard(
      "m",
      testHttp(routedFetch({ [`${GH}/m/jobs`]: body })),
    );
    expect(res.jobs[0]).toMatchObject({ remote: false, employmentType: "contract", descriptionText: null });
  });
});

describe("lever connector", () => {
  it("parses the Arvor board with lists, workplaceType and categories", async () => {
    const f = routedFetch({
      "api.lever.co/v0/postings/arvor-insurance": fixture("lever-board-arvor-insurance.json"),
    });
    const res = await CONNECTORS.lever.fetchBoard("arvor-insurance", testHttp(f));
    expect(f.calls[0]).toBe("https://api.lever.co/v0/postings/arvor-insurance?mode=json&skip=0&limit=100");
    expect(res.rawBody).toBe(fixture("lever-board-arvor-insurance.json"));
    expect(res.invalidJobs).toBe(0);
    expect(res.jobs).toHaveLength(3);
    expect(res.jobs[0]).toMatchObject({
      externalJobId: "c9c3140e-fc8a-493b-a279-6f8235049e8f",
      title: "Account Executive (Commercial P&C)",
      location: "New York",
      remote: true,
      department: "Service and Operations",
      employmentType: "full_time",
      jobUrl: "https://jobs.lever.co/arvor-insurance/c9c3140e-fc8a-493b-a279-6f8235049e8f",
      applyUrl: "https://jobs.lever.co/arvor-insurance/c9c3140e-fc8a-493b-a279-6f8235049e8f/apply",
      publishedAt: new Date(1760975876539),
    });
    const text = res.jobs[0]?.descriptionText ?? "";
    expect(text).toMatch(/^About Arvor Insurance\n/);
    expect(text).toContain("\nWhat You’ll Do\n\n- Client Management:\n- Serve as an Account Executive");
    expect(text).toContain("Why Join Arvor");
    for (const j of res.jobs) expectPlainText(j);
  });

  it("pages with skip/limit until a page has fewer than 100", async () => {
    const page = (n: number, from: number) =>
      JSON.stringify(
        Array.from({ length: n }, (_, i) => ({
          id: `id-${from + i}`,
          text: `Backend Engineer ${from + i}`,
          hostedUrl: `https://jobs.lever.co/big/id-${from + i}`,
        })),
      );
    const p1 = page(100, 0);
    const p2 = page(100, 100);
    const p3 = page(5, 200);
    const f = routedFetch({
      "api.lever.co/v0/postings/big?mode=json&skip=0&limit=100": p1,
      "api.lever.co/v0/postings/big?mode=json&skip=100&limit=100": p2,
      "api.lever.co/v0/postings/big?mode=json&skip=200&limit=100": p3,
    });
    const res = await CONNECTORS.lever.fetchBoard("big", testHttp(f));
    expect(res.jobs).toHaveLength(205);
    expect(f.calls).toHaveLength(3);
    expect(JSON.parse(res.rawBody)).toEqual([JSON.parse(p1), JSON.parse(p2), JSON.parse(p3)]);
  });

  it("falls back to the EU host once on a 404", async () => {
    const f = routedFetch({ "api.eu.lever.co/v0/postings/eu-co": "[]" });
    const res = await CONNECTORS.lever.fetchBoard("eu-co", testHttp(f));
    expect(res.jobs).toEqual([]);
    expect(f.calls.map((u) => new URL(u).host)).toEqual(["api.lever.co", "api.eu.lever.co"]);

    const missing = routedFetch({});
    await expect(CONNECTORS.lever.fetchBoard("gone", testHttp(missing))).rejects.toMatchObject({
      kind: "http",
      status: 404,
    });
    expect(missing.calls).toHaveLength(2);
  });
});

describe("ashby connector", () => {
  it("parses the Alterion board with isRemote and workplaceType", async () => {
    const f = routedFetch({
      "api.ashbyhq.com/posting-api/job-board/alterion": fixture("ashby-board-alterion.json"),
    });
    const res = await CONNECTORS.ashby.fetchBoard("alterion", testHttp(f));
    expect(f.calls[0]).toBe(
      "https://api.ashbyhq.com/posting-api/job-board/alterion?includeCompensation=true",
    );
    expect(res.jobs).toHaveLength(4);
    expect(res.jobs[0]).toMatchObject({
      externalJobId: "8794ade6-fdb2-4a56-93fb-0db8c00af413",
      title: "Senior Applied AI Engineer",
      location: "San Francisco Office",
      remote: false, // OnSite
      department: "Engineering",
      employmentType: "full_time",
      jobUrl: "https://jobs.ashbyhq.com/alterion/8794ade6-fdb2-4a56-93fb-0db8c00af413",
      applyUrl: "https://jobs.ashbyhq.com/alterion/8794ade6-fdb2-4a56-93fb-0db8c00af413/application",
    });
    // isRemote true wins over workplaceType Hybrid
    expect(res.jobs.find((j) => j.title === "Forward Deployment Engineer")?.remote).toBe(true);
    for (const j of res.jobs) expectPlainText(j);
  });

  it("skips unlisted jobs and percent-decodes seed slugs", async () => {
    const body = JSON.stringify({
      jobs: [
        { id: "a", title: "Backend Engineer", jobUrl: "https://jobs.ashbyhq.com/x/a", isListed: false },
        {
          id: "b",
          title: "Data Engineer",
          jobUrl: "https://jobs.ashbyhq.com/x/b",
          descriptionPlain: "Plain\n\n\n\ntext",
        },
      ],
    });
    const f = routedFetch({ "api.ashbyhq.com/posting-api/job-board/blacksmith%20agency": body });
    const res = await CONNECTORS.ashby.fetchBoard("blacksmith%20agency", testHttp(f));
    expect(res.jobs.map((j) => j.externalJobId)).toEqual(["b"]);
    expect(res.invalidJobs).toBe(0);
    expect(res.jobs[0]?.descriptionText).toBe("Plain\n\ntext");
  });
});

describe("workable connector", () => {
  it("parses the Awesome Motive board, merging per-location rows of one shortcode", async () => {
    const f = routedFetch({
      "apply.workable.com/api/v1/widget/accounts/awesomemotive": fixture("workable-board-awesomemotive.json"),
    });
    const res = await CONNECTORS.workable.fetchBoard("awesomemotive", testHttp(f));
    expect(f.calls[0]).toBe("https://apply.workable.com/api/v1/widget/accounts/awesomemotive?details=true");
    expect(res.invalidJobs).toBe(0);
    expect(res.jobs).toHaveLength(1);
    expect(res.jobs[0]).toMatchObject({
      externalJobId: "EAE33061D1",
      title: "AI Engineer",
      location: "Brazil / India / Miami Beach, Florida, United States",
      remote: true,
      department: "Product",
      employmentType: "full_time",
      jobUrl: "https://apply.workable.com/j/EAE33061D1",
      applyUrl: "https://apply.workable.com/j/EAE33061D1/apply",
      publishedAt: new Date("2026-11-09T00:00:00.000Z"),
    });
    expectPlainText(res.jobs[0] as SourceJob);
  });
});

describe("workable row order", () => {
  it("gives the same location and content hash whatever order the per-location rows come in", async () => {
    const original = JSON.parse(fixture("workable-board-awesomemotive.json")) as { jobs: unknown[] };
    const reversed = { ...original, jobs: [...original.jobs].reverse() };
    const url = "apply.workable.com/api/v1/widget/accounts/awesomemotive";
    const a = await CONNECTORS.workable.fetchBoard(
      "awesomemotive",
      testHttp(routedFetch({ [url]: JSON.stringify(original) })),
    );
    const b = await CONNECTORS.workable.fetchBoard(
      "awesomemotive",
      testHttp(routedFetch({ [url]: JSON.stringify(reversed) })),
    );
    expect(b.jobs[0]?.location).toBe(a.jobs[0]?.location);
    expect(await contentHash(b.jobs[0] as SourceJob, "")).toBe(await contentHash(a.jobs[0] as SourceJob, ""));
  });
});

describe("contract check", () => {
  it("fails a board whose jobs are mostly invalid (a renamed field), and passes the recorded one", async () => {
    const broken = JSON.parse(fixture("greenhouse-board-pulumicorporation.json")) as {
      jobs: Record<string, unknown>[];
    };
    for (const j of broken.jobs) delete j.absolute_url;
    const results = async (body: string) =>
      runContractCheck(
        testHttp(
          routedFetch({
            "boards-api.greenhouse.io/v1/boards/pulumicorporation/jobs": body,
            "boards-api.greenhouse.io/v1/boards/pulumicorporation/jobs/8037733003": fixture(
              "greenhouse-job-8037733003-questions.json",
            ),
          }),
        ),
      );
    const bad = (await results(JSON.stringify(broken))).find(
      (r) => r.check === "greenhouse:pulumicorporation",
    );
    expect(bad?.ok).toBe(false);
    expect(bad?.detail).toContain("more than half invalid");
    const good = (await results(fixture("greenhouse-board-pulumicorporation.json"))).find(
      (r) => r.check === "greenhouse:pulumicorporation",
    );
    expect(good?.ok).toBe(true);
  });
});
