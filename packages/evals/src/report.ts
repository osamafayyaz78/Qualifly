/** Markdown report of one eval run (posted to the Actions job summary by evals.yml). */
import type { Calibration } from "./calibrate";
import type { GoldSetName } from "./data";
import { type EvalScores, GATE, type GateResult, pct } from "./score";

export interface ReportInput {
  mode: "recorded" | "live";
  promptVersions: { question: string; description: string };
  threshold: number;
  sets: Record<GoldSetName, { exists: boolean; rows: number; reviewed: number }>;
  scores: EvalScores;
  gate: GateResult;
  calibration: Calibration | null;
  notices: string[];
  missingRecordings: string[];
  /** Live runs: spend of this run in USD, when known. */
  costUsd?: number | null;
  /** Paid model calls in a live run; the rest were replayed from recordings (fill mode). */
  liveCalls?: number | null;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 140);

export function renderReport(r: ReportInput): string {
  const s = r.scores;
  const verdict = r.missingRecordings.length
    ? "❌ **Failed: recordings missing**"
    : !r.gate.passed
      ? r.gate.provisional
        ? "⚠️ **Below the gate (provisional: does not block)**"
        : "❌ **Below the gate**"
      : r.gate.provisional
        ? "⚠️ **Gate met (provisional)**"
        : "✅ **Gate passed**";
  const out: string[] = [
    `## Qualifly normalization eval (${r.mode})`,
    "",
    verdict,
    "",
    `Prompts: \`${r.promptVersions.question}\`, \`${r.promptVersions.description}\` · confidence threshold ${r.threshold}${
      r.costUsd != null ? ` · spend $${r.costUsd.toFixed(4)}` : ""
    }${r.liveCalls != null ? ` · ${r.liveCalls} new model call(s), the rest replayed` : ""}`,
    "",
  ];
  if (r.notices.length) out.push(...r.notices.map((n) => `> ${n}`), "");
  if (r.gate.failures.length) out.push("**Gate failures**", "", ...r.gate.failures.map((f) => `- ${f}`), "");
  if (r.gate.provisionalReasons.length)
    out.push("**Provisional because**", "", ...r.gate.provisionalReasons.map((f) => `- ${f}`), "");
  if (r.missingRecordings.length)
    out.push(
      `**Missing recordings (${r.missingRecordings.length})**`,
      "",
      ...r.missingRecordings.slice(0, 20).map((m) => `- ${m}`),
      "",
    );

  out.push("### Gold sets", "", "| Set | Rows | Reviewed |", "|---|---|---|");
  for (const [name, v] of Object.entries(r.sets))
    out.push(`| ${name} | ${v.exists ? v.rows : "missing"} | ${v.exists ? v.reviewed : "—"} |`);
  out.push("");

  out.push("### Scores", "", "| Metric | Value | Gate |", "|---|---|---|");
  if (s.questions) {
    out.push(
      `| Type accuracy (${s.questions.n} questions) | ${pct(s.questions.accuracy)} | ≥ ${pct(GATE.typeAccuracy)} |`,
    );
    out.push(
      `| Key fields (${s.questions.keyFields.compared} compared) | ${pct(s.questions.keyFields.accuracy)} | ≥ ${pct(GATE.keyFields)} |`,
    );
  }
  if (s.prefilter)
    out.push(
      `| Pre-filter recall (${s.prefilter.sentences} sentences) | ${pct(s.prefilter.recall)} | ≥ ${pct(GATE.prefilterRecall)} |`,
    );
  if (s.descriptions) {
    out.push(
      `| Description recall by type (${s.descriptions.postings} postings) | ${pct(s.descriptions.recall)} | reported |`,
    );
    out.push(`| Description precision by type | ${pct(s.descriptions.precision)} | reported |`);
  }
  if (s.language)
    out.push(
      `| Language detection (${s.language.n}) | ${pct(s.language.accuracy)} | ≥ ${pct(GATE.language)} |`,
    );
  if (s.titles) {
    out.push(`| IT title precision (${s.titles.n}) | ${pct(s.titles.precision)} | reported (target 95%) |`);
    out.push(`| IT title recall | ${pct(s.titles.recall)} | reported |`);
    out.push(`| IT track accuracy | ${pct(s.titles.trackAccuracy)} | reported |`);
  }
  const h = s.humanOnly;
  if (h?.questions)
    out.push(
      `| Type accuracy, Osama-reviewed rows only (${h.questions.n}) | ${pct(h.questions.accuracy)} | reported (D39) |`,
    );
  if (h?.descriptions)
    out.push(
      `| Description recall, Osama-reviewed rows only (${h.descriptions.postings}) | ${pct(h.descriptions.recall)} | reported (D39) |`,
    );
  out.push(`| Gold items with a condition matching the skip list | ${s.skipConflicts.length} | 0 |`, "");

  if (s.questions) {
    out.push("### Per type", "", "| Type | Gold items | Accuracy | Gated |", "|---|---|---|---|");
    for (const [t, v] of Object.entries(s.questions.perType).sort())
      out.push(`| ${t} | ${v.n} | ${pct(v.accuracy)} | ${v.gated ? "yes" : "no (< 15)"} |`);
    out.push(
      "",
      `Statuses: ${s.questions.statuses.classified} classified, ${s.questions.statuses.needs_review} needs review, ${s.questions.statuses.pending} failed.`,
      "",
    );
  }
  if (r.calibration) {
    const c = r.calibration;
    out.push(
      "### Calibration",
      "",
      c.threshold === null
        ? `No threshold reaches ${pct(c.target)} type accuracy.`
        : `Lowest threshold with ≥ ${pct(c.target)} accepted accuracy: **${c.threshold}** (${c.accepted} items, ${pct(c.accuracy)}, coverage ${pct(c.coverage)}).`,
      "",
    );
  }
  if (s.questions?.failures.length) {
    out.push("### Why items failed", "", "| Count | Error |", "|---|---|");
    for (const f of s.questions.failures.slice(0, 10)) out.push(`| ${f.count} | ${cell(f.error)} |`);
    out.push("");
  }
  if (s.questions?.mistakes.length) {
    out.push(
      "### Question mistakes (first 150)",
      "",
      "| Id | Question | Gold | Predicted |",
      "|---|---|---|---|",
    );
    for (const m of s.questions.mistakes.slice(0, 150))
      out.push(
        `| ${m.id} | ${cell(m.text)} | ${m.gold.join(", ") || "—"} | ${
          m.predicted === null ? "failed" : m.predicted.join(", ") || "—"
        }${m.fields ? ` (fields: ${m.fields.join(", ")})` : ""} |`,
      );
    out.push("");
  }
  if (s.prefilter?.missed.length) {
    out.push("### Requirement sentences the pre-filter drops (first 20)", "");
    for (const m of s.prefilter.missed.slice(0, 20)) out.push(`- ${m.id}: ${cell(m.sentence)}`);
    out.push("");
  }
  if (s.skipConflicts.length) {
    out.push("### Skip-list conflicts", "");
    for (const c of s.skipConflicts) out.push(`- ${c.id} (${c.rule}): ${cell(c.text)}`);
    out.push("");
  }
  if (s.titles?.falsePositives.length) {
    out.push("### Titles kept as IT but labeled not IT (first 20)", "");
    for (const t of s.titles.falsePositives.slice(0, 20)) out.push(`- ${cell(t)}`);
    out.push("");
  }
  return out.join("\n");
}
