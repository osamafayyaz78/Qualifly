import { describe, expect, it } from "vitest";
import { contentHash, questionSetHash, questionTextHash } from "../src/hash";
import { htmlToText } from "../src/html-to-text";
import { itTrack } from "../src/it-filter";
import { joinLocations, normalizeEmploymentType, remoteFromText } from "../src/normalize";
import type { SourceJob } from "../src/types";
import { fixture } from "./helpers";

describe("htmlToText", () => {
  it("decodes Greenhouse's HTML-escaped HTML before handling tags", () => {
    const text = htmlToText("&lt;p&gt;We&#39;re hiring &amp;amp; growing&lt;/p&gt;&lt;p&gt;Second&lt;/p&gt;");
    expect(text).toBe("We're hiring & growing\nSecond");
  });

  it("turns lists into bullets and block ends into line breaks", () => {
    const text = htmlToText(
      "<h2>About</h2><p>Intro <strong>bold</strong> and <a href='https://x.io'>a link</a></p>" +
        "<ul><li>One</li>\n<li><p>Two</p></li><li></li></ul><div>After</div>line<br>break",
    );
    expect(text).toBe("About\nIntro bold and a link\n\n- One\n- Two\n\nAfter\nline\nbreak");
  });

  it("drops scripts and styles with their content, and decodes entities", () => {
    const text = htmlToText(
      "<style>p{color:red}</style><p>Salary &lt; 100k &mdash; caf&eacute; &#x2019;s&nbsp;&nbsp;ok</p><script>alert(1)</script>",
    );
    expect(text).toBe("Salary < 100k — café ’s ok");
  });

  it("allows at most one blank line in a row and trims lines", () => {
    expect(htmlToText("<p>  a   b  </p><br><br><br><p>c</p>")).toBe("a b\n\nc");
  });

  it("decodes text escaped more than twice (as on Bitwarden's Greenhouse board)", () => {
    const text = htmlToText(
      "&lt;ul&gt;&lt;li&gt;Cross-Functional Partnership &amp;amp;amp; Collaboration&lt;/li&gt;&lt;/ul&gt;",
    );
    expect(text).toBe("- Cross-Functional Partnership & Collaboration");
  });

  it("leaves text that only looks like a tag after decoding as text", () => {
    expect(htmlToText("&amp;lt;not a tag&amp;gt;")).toBe("<not a tag>");
  });
});

describe("normalizeEmploymentType", () => {
  it.each([
    ["FullTime", "full_time"],
    ["Full time, Exempt", "full_time"],
    ["Full-time", "full_time"],
    ["PartTime", "part_time"],
    ["Part-time", "part_time"],
    ["Intern", "internship"],
    ["Summer Internship", "internship"],
    ["Contract", "contract"],
    ["Contractor (6 months)", "contract"],
    ["Temporary", "temporary"],
    ["Other", null],
    ["", null],
    [null, null],
    [undefined, null],
  ] as const)("%s → %s", (raw, expected) => {
    expect(normalizeEmploymentType(raw)).toBe(expected);
  });
});

describe("remoteFromText", () => {
  it("prefers remote, then hybrid/on-site/in-office, else null", () => {
    expect(remoteFromText("PST", "Remote")).toBe(true); // Pulumi: location PST, office Remote
    expect(remoteFromText("Hybrid - London", "Remote (US)")).toBe(true);
    expect(remoteFromText("Berlin (Hybrid)")).toBe(false);
    expect(remoteFromText("Onsite in NYC")).toBe(false);
    expect(remoteFromText("On-site")).toBe(false);
    expect(remoteFromText("In-office, Austin")).toBe(false);
    expect(remoteFromText("San Francisco, CA", null, undefined)).toBeNull();
    expect(remoteFromText("Remoteville")).toBeNull();
  });

  it("joins up to six distinct locations, primary first", () => {
    expect(joinLocations("A", ["B", "a", " C ", null, "D", "E", "F", "G"])).toBe("A / B / C / D / E / F");
    expect(joinLocations(null, [])).toBeNull();
  });
});

const job: SourceJob = {
  externalJobId: "1",
  title: "Backend Engineer",
  location: "Remote",
  remote: true,
  department: "Engineering",
  employmentType: "full_time",
  descriptionText: "Build things",
  applyUrl: "https://example.com/apply",
  jobUrl: "https://example.com/job",
  publishedAt: new Date("2026-01-01"),
};

describe("hashes", () => {
  it("contentHash covers only the listed fields, whatever the key order", async () => {
    const reordered = Object.fromEntries(Object.entries(job).reverse()) as unknown as SourceJob;
    const h = await contentHash(job, "");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await contentHash(reordered, "")).toBe(h);
    const sameContent: SourceJob = {
      ...job,
      applyUrl: "https://other.example/a",
      publishedAt: null,
      externalJobId: "2",
    };
    expect(await contentHash(sameContent, "")).toBe(h);
    expect(await contentHash({ ...job, descriptionText: "Build other things" }, "")).not.toBe(h);
    expect(await contentHash(job, "abc")).not.toBe(h);
  });

  it("questionTextHash depends on label, field type and options, not on whitespace or other fields", async () => {
    const q = {
      label: "Do you need sponsorship?",
      fieldType: "single_select" as const,
      options: [{ label: "Yes" }, { label: "No" }],
    };
    const h = await questionTextHash(q);
    expect(await questionTextHash({ ...q, label: "  Do you   need sponsorship? " })).toBe(h);
    expect(await questionTextHash({ ...q, options: [{ label: "No" }, { label: "Yes" }] })).not.toBe(h);
    expect(
      await questionTextHash({ ...q, options: [{ label: "Yes" }, { label: "No" }, { label: "Maybe" }] }),
    ).not.toBe(h);
    expect(await questionTextHash({ ...q, fieldType: "multi_select" })).not.toBe(h);
    expect(await questionTextHash({ ...q, label: "do you need sponsorship?" })).not.toBe(h);
  });

  it("questionSetHash is empty for no questions and covers order and required flags", async () => {
    expect(await questionSetHash([])).toBe("");
    const a = { textHash: "a", required: true };
    const b = { textHash: "b", required: false };
    const h = await questionSetHash([a, b]);
    expect(await questionSetHash([b, a])).not.toBe(h);
    expect(await questionSetHash([a, { ...b, required: true }])).not.toBe(h);
  });
});

describe("itTrack", () => {
  it("matches the prototype on all 3,000 titles of the parity set", () => {
    const parity = JSON.parse(fixture("it-filter-parity.json")) as { title: string; track: string | null }[];
    expect(parity).toHaveLength(3000);
    const mismatches = parity.filter((p) => (itTrack(p.title)?.track ?? null) !== p.track);
    expect(mismatches).toEqual([]);
  });

  it("marks core and adjacent tracks and rejects non-IT titles", () => {
    expect(itTrack("Senior Software Engineer, Agentic AI")).toEqual({
      track: "software_general",
      core: true,
    });
    expect(itTrack("Solutions Architect")).toEqual({ track: "solutions_engineering", core: false });
    expect(itTrack("Enterprise Account Executive (EMEA)")).toBeNull();
    expect(itTrack("Senior Product Marketing Manager")).toBeNull();
    expect(itTrack("")).toBeNull();
    expect(itTrack(null)).toBeNull();
  });
});
