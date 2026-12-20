/**
 * One-off: converts the labeling agent's draft gold files (Spec 02 §8.1) into the format of src/data.ts.
 * Usage: pnpm --filter @qualifly/evals exec tsx scripts/import-drafts.ts <drafts-dir>
 * Rows stay `reviewed: false` until Osama reviews them in the review sheet.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { questionTextHash } from "@qualifly/sources";
import { GoldDescription, GoldQuestion, GoldTitle, LanguageItem } from "../src/data";

const dir = process.argv[2];
if (!dir) throw new Error("usage: import-drafts.ts <drafts-dir>");
const out = join(import.meta.dirname, "..", "data");

// biome-ignore lint/suspicious/noExplicitAny: draft rows are validated below with the real schemas
const read = (f: string): any[] =>
  readFileSync(join(dir, f), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
const write = (f: string, rows: unknown[]) =>
  writeFileSync(join(out, f), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);

const questions = [];
for (const q of read("gold-questions.jsonl")) {
  const options = q.options ? q.options.map((o: { label: string }) => o.label) : null;
  const textHash = await questionTextHash({
    label: q.text,
    fieldType: q.fieldType,
    options: q.options ? q.options.map((o: { label: string }) => ({ label: o.label })) : null,
  });
  questions.push(
    GoldQuestion.parse({
      id: q.id,
      text: q.text,
      fieldType: q.fieldType,
      options,
      isScreening: q.expected.isScreening,
      conditions: q.expected.conditions,
      reviewed: false,
      note: [q.difficulty && `difficulty: ${q.difficulty}`, q.labelNote].filter(Boolean).join(". "),
      textHash,
    }),
  );
}
write("gold-questions.jsonl", questions);

const descriptions = read("gold-descriptions.jsonl").map((d) =>
  GoldDescription.parse({
    id: d.id,
    ats: d.ats,
    title: d.title,
    postingId: d.postingId,
    descriptionText: d.descriptionText,
    requirements: d.expected.requirements.map((r: { quote: string; conditions: unknown[] }) => ({
      sentence: r.quote,
      conditions: r.conditions,
    })),
    reviewed: false,
    note: d.labelNote,
  }),
);
write("gold-descriptions.jsonl", descriptions);

const titles = read("gold-titles.jsonl").map((t) =>
  GoldTitle.parse({
    id: t.id,
    title: t.title,
    isIt: t.expectedIsIT,
    track: t.expectedIsIT ? t.expectedTrack : null,
    reviewed: false,
    note: [t.fromStored ? "stored posting" : "rejected by the filter", t.labelNote]
      .filter(Boolean)
      .join(". "),
  }),
);
write("gold-titles.jsonl", titles);

const language = read("language.jsonl").map((l) =>
  LanguageItem.parse({ id: l.id, text: l.excerpt, language: l.expected, reviewed: false, note: l.labelNote }),
);
write("language.jsonl", language);

console.log(
  `questions ${questions.length}, descriptions ${descriptions.length}, titles ${titles.length}, language ${language.length}`,
);
