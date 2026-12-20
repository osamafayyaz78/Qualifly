/** Language detection (§7.1), skip list (§7.3) and the description pre-filter and quote check (§7.5). */
import { describe, expect, it } from "vitest";
import { detectLanguage, englishShare } from "../src/language";
import {
  findQuote,
  isRequirementCandidate,
  normalizeQuote,
  PREFILTER_MAX_CHARS,
  PREFILTER_MAX_SENTENCES,
  prefilter,
  splitSentences,
} from "../src/prefilter";
import { matchSkipList, SKIP_PATTERNS } from "../src/skip-list";
import { englishDescription } from "./helpers";

describe("detectLanguage", () => {
  it("treats a posting that announces an English version as English", () => {
    const french = Array.from(
      { length: 450 },
      () => "nous cherchons une personne passionnée par le développement",
    ).join(" ");
    expect(detectLanguage(french)).toBe("other");
    expect(
      detectLanguage(`**English version below** ${french} English version: we are looking for you`),
    ).toBe("en");
  });

  const en = englishDescription("You must be authorized to work in the United States.");
  const de = [
    "Wir suchen eine erfahrene Softwareentwicklerin oder einen erfahrenen Softwareentwickler für unser Team in Berlin.",
    "Du arbeitest eng mit Produkt und Design zusammen und verantwortest neue Funktionen von der Idee bis zum Betrieb.",
    "Wir bieten flexible Arbeitszeiten, ein Weiterbildungsbudget und ein modernes Büro mitten in der Stadt.",
    "Voraussetzung sind mehrere Jahre Erfahrung mit TypeScript sowie sehr gute Deutschkenntnisse in Wort und Schrift.",
  ].join(" ");
  const fr = [
    "Nous recherchons un ingénieur logiciel expérimenté pour rejoindre notre équipe produit à Paris.",
    "Vous travaillerez avec les équipes de conception et de données pour livrer des fonctionnalités fiables.",
    "Une excellente maîtrise du français est indispensable, ainsi que plusieurs années d'expérience en développement.",
    "Nous offrons un environnement de travail hybride, des tickets restaurant et une mutuelle complète pour tous.",
  ].join(" ");

  it("detects English by the share of function words", () => {
    expect(detectLanguage(en)).toBe("en");
    expect(englishShare(en).share).toBeGreaterThanOrEqual(0.12);
  });

  it("marks German and French descriptions as other", () => {
    expect(detectLanguage(de)).toBe("other");
    expect(detectLanguage(fr)).toBe("other");
  });

  it("treats fewer than 40 words, empty and null as English (too short to judge)", () => {
    expect(detectLanguage("Senior Backend Engineer – Berlin, Deutschland, Vollzeit")).toBe("en");
    expect(detectLanguage("")).toBe("en");
    expect(detectLanguage(null)).toBe("en");
  });

  it("looks only at the opening (first 100 words, D40)", () => {
    expect(detectLanguage(`${de} `.repeat(20) + en.repeat(30))).toBe("other");
    // English boilerplate first, then another language: English (Osama's call on language.jsonl l014–l017).
    expect(detectLanguage(en.repeat(10) + `${de} `.repeat(40))).toBe("en");
  });
});

describe("skip list", () => {
  // The 20 most frequent free-text non-screening questions in production (19 Dec 2026), all asked thousands of times.
  const top20 = [
    ["LinkedIn Profile", "text"],
    ["Website", "text"],
    ["Legal First Name", "text"],
    ["Legal Last Name", "text"],
    ["How did you hear about this job?", "text"],
    ["If other, please specify", "text"],
    ["Please specify", "text"],
    ["If (f) Other, please explain:", "text"],
    ["Portfolio or Cover Letter", "file"],
    ["Preferred Name", "text"],
    ["Preferred First Name", "text"],
    ["Legal Name (if different than above)", "text"],
    ["Would you like to include your LinkedIn profile, personal website or blog?", "text"],
    ["Professional Profile (LinkedIn, Github, Website, etc)", "text"],
    ["If you answered MongoDB Employee, MongoDB Event, or Other, please specify here:", "text"],
    ["Legal Name", "text"],
    ["If yes, please identify name of person / vendor and describe relationship / association:", "text"],
    ["If yes, please describe:", "text"],
    ["Gender Pronouns (She/Her/Hers, He/Him/His, They/Them/Theirs, etc.)", "text"],
    ["GitHub", "text"],
  ] as const;

  it.each(top20)("skips %s (%s) without an LLM call", (text, fieldType) => {
    expect(matchSkipList({ text, fieldType })).not.toBeNull();
  });

  const examples: Record<string, string> = {
    first_name: "First Name",
    last_name: "Last Name",
    legal_name: "Legal Name",
    preferred_name: "Preferred Last Name (if different from legal last name)",
    full_name: "Full name",
    name_alone: "Name",
    name_prefer: "What's the name you'd prefer us to use throughout the interview process?",
    name_pronunciation: "Name Pronunciation",
    pronouns: "Preferred Pronouns",
    email: "Email",
    phone: "Phone",
    address_line: "Address Line 1",
    city_alone: "City",
    postal_code: "Postal/Zip Code",
    linkedin: "LinkedIn URL",
    github: "Github",
    website: "Website",
    portfolio: "Portfolio",
    twitter: "Twitter",
    personal_site: "Personal site",
    blog: "Blog",
    stackexchange: "StackExchange",
    how_did_you_hear: "How did you hear about us?",
    referred_by: "Referred by",
    referral: "Referral source",
    who_referred: "Who referred you",
    if_other: "If other, please specify",
    if_yes_explain: "If yes, please explain",
    please_specify: "Please specify",
    anything_else: "Is there anything else you would like us to know?",
    additional_information: "Additional information",
    resume: "Résumé",
    cv: "CV",
    cover_letter: "Cover Letter",
    transcript: "If willing to share your transcripts, please upload them here.",
    work_sample: "Work sample upload",
  };

  it("has a test example for every pattern", () => {
    expect(Object.keys(examples).sort()).toEqual(SKIP_PATTERNS.map((p) => p.id).sort());
  });

  it.each(Object.entries(examples))("pattern %s matches %j", (id, text) => {
    const p = SKIP_PATTERNS.find((x) => x.id === id);
    expect(p?.pattern.test(text)).toBe(true);
    expect(matchSkipList({ text, fieldType: "text" })).not.toBeNull();
  });

  it("is never applied to selects, booleans or unknown field types", () => {
    for (const fieldType of ["single_select", "multi_select", "boolean", "other"] as const) {
      expect(matchSkipList({ text: "How did you hear about us?", fieldType })).toBeNull();
    }
    expect(matchSkipList({ text: "LinkedIn Profile", fieldType: null })).toBeNull();
  });

  it.each([
    "If located in the US, in what city and state do you reside?",
    "In what countries do you have the unrestricted right to work?",
    "If you're not authorized to work at the stated location, what sponsorship would you require for the role?",
    "What are your salary expectations?",
    "Where are you currently located? (city, state)",
    'What is the address from which you plan on working? If you would need to relocate, please type "relocating".',
    "Country",
    "When is the earliest you would want to start working with us?",
  ])("does not skip the screening-looking free-text question %j", (text) => {
    expect(matchSkipList({ text, fieldType: "text" })).toBeNull();
  });
});

describe("splitSentences", () => {
  it("splits lines and sentences, strips bullets and keeps abbreviations together", () => {
    const text = [
      "About the role. You will build APIs!",
      "• 5+ years of experience with Go, e.g. building services.",
      "- Must be a U.S. citizen. Remote within the US only.",
      "1) Bachelor's degree in CS.",
      "",
      "   ",
    ].join("\n");
    expect(splitSentences(text)).toEqual([
      "About the role.",
      "You will build APIs!",
      "5+ years of experience with Go, e.g. building services.",
      "Must be a U.S. citizen.",
      "Remote within the US only.",
      "Bachelor's degree in CS.",
    ]);
  });
});

describe("prefilter", () => {
  it.each([
    "5+ years of professional experience required.",
    "Minimum 3 yrs exp in backend development.",
    "Bachelor's degree in Computer Science or equivalent.",
    "You must be authorized to work in the United States.",
    "We are unable to sponsor visas.",
    "Candidates must reside in Canada.",
    "This role is remote within the EU.",
    "You must overlap at least 4 hours with EST.",
    "This is a hybrid role in our London office.",
    "Active TS/SCI clearance required.",
    "Fluent German is required.",
    "AWS certification required.",
    "The salary range is $120,000 - $150,000.",
    "Our notice period expectation is 30 days or less.",
    // Real examples the first pattern set missed (gold-set labeling, 19 Dec 2026).
    "works in person 4–5 days per week",
    "Three anchor days in our Austin office",
    "Location: India, Remote",
    "Remote UK",
    "BSc/MSc in Computer Science",
    "graduating in 2027",
    "able to start immediately",
    "comfortable with graveyard shift",
    "we hire in the following locations: Australia, Singapore, Japan",
    "B.S. in Electrical Engineering",
    "BA or BEng in a technical field",
    // Home-office equipment (consensus labels, D39, 20 Dec 2026).
    "Main Internet Service Speed: at least 25 Mbps wired connection",
    "Main and backup computer: at least 1.8 GHz processor with at least 4GB RAM",
    "USB Headset with Noise Cancellation feature",
    "Working Webcam",
  ])("keeps %j", (s) => {
    expect(isRequirementCandidate(s)).toBe(true);
  });

  it.each([
    "We love dogs and coffee.",
    "You will design and build reliable services for our customers.",
    "Our p99 latency is under 200 ms for most requests.",
    "We celebrate msft-style hack weeks and bsides talks.",
    // LinkedIn tracking tags (production trial, 20 Dec 2026).
    "#LI-Hybrid",
    "#LI-Onsite",
    "#LI-Remote #LI-AB1",
  ])("drops %j", (s) => {
    expect(isRequirementCandidate(s)).toBe(false);
  });

  it("returns nothing when no sentence matches", () => {
    expect(prefilter("We build tools.\nJoin us!").sentences).toEqual([]);
    expect(prefilter(null).sentences).toEqual([]);
  });

  it("keeps at most 60 sentences and 6,000 characters, first ones win", () => {
    const many = Array.from(
      { length: 100 },
      (_, i) => `Requirement ${i}: 5 years of experience required.`,
    ).join("\n");
    const r = prefilter(many);
    expect(r.matched).toBe(100);
    expect(r.sentences).toHaveLength(PREFILTER_MAX_SENTENCES);
    expect(r.sentences[0]).toBe("Requirement 0: 5 years of experience required.");

    const long = Array.from(
      { length: 30 },
      (_, i) => `Sentence ${i} needs 5 years of experience ${"x".repeat(400)}.`,
    ).join("\n");
    const r2 = prefilter(long);
    expect(r2.sentences.join("").length).toBeLessThanOrEqual(PREFILTER_MAX_CHARS);
    expect(r2.sentences.length).toBeLessThan(30);
    expect(r2.sentences[0]?.startsWith("Sentence 0 ")).toBe(true);
  });
});

describe("quote check", () => {
  const kept = [
    "You must be authorized to work in the United States.",
    "5+ years of Go experience required, 7 preferred.",
  ];

  it("accepts exact quotes, whole or partial, ignoring whitespace and quote style", () => {
    expect(findQuote("5+ years of Go experience required", kept)).toBe(kept[1]);
    expect(findQuote("  You must be authorized  to work in the United States. ", kept)).toBe(kept[0]);
    expect(normalizeQuote("It’s “fine” – really")).toBe('It\'s "fine" - really');
  });

  it("rejects invented or paraphrased text", () => {
    expect(findQuote("You must be a US citizen.", kept)).toBeNull();
    expect(findQuote("5 years of Go experience required", kept)).toBeNull();
    expect(findQuote("", kept)).toBeNull();
  });

  it("accepts a quote spanning two kept sentences and returns the first", () => {
    expect(findQuote("United States. 5+ years", kept)).toBe(kept[0]);
  });
});
