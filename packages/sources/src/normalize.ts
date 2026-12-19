/**
 * Small normalizers shared by the connectors (Spec 01 §7.4, Q9, Q10).
 * When the wording is not clear the answer is null: "unknown" beats a wrong value.
 */
import { type EmploymentType, HttpUrl } from "@qualifly/core";

/** Collapses runs of whitespace and trims; null for empty or missing text. */
export function collapse(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  const s = String(text).replace(/\s+/g, " ").trim();
  return s || null;
}

/** ATS wording ("FullTime", "Full time, Exempt", "Full-time", "Intern", ...) to EmploymentType, else null. */
export function normalizeEmploymentType(raw: string | null | undefined): EmploymentType | null {
  if (!raw) return null;
  // "FullTime" -> "full time"; punctuation and dashes become spaces.
  const s = String(raw)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
  if (!s) return null;
  if (/\bintern(ship)?s?\b/.test(s)) return "internship";
  if (/\b(temporary|temp|seasonal|fixed term)\b/.test(s)) return "temporary";
  if (/\b(contract|contractor|freelance|freelancer)\b/.test(s)) return "contract";
  if (/\bpart ?time\b/.test(s)) return "part_time";
  if (/\bfull ?time\b/.test(s)) return "full_time";
  return null;
}

/**
 * Remote flag from free text (§7.4): any part saying "remote" → true; else any part saying hybrid, on-site or
 * in-office → false; else null.
 */
export function remoteFromText(...parts: (string | null | undefined)[]): boolean | null {
  const texts = parts.filter((p): p is string => typeof p === "string" && p.trim() !== "");
  if (texts.some((t) => /\bremote\b/i.test(t))) return true;
  if (texts.some((t) => /\bhybrid\b|\bon[- ]?site\b|\bin[- ]office\b/i.test(t))) return false;
  return null;
}

/** Primary location first, then up to 5 more distinct ones, joined with " / " (§5.2). */
export function joinLocations(
  primary: string | null | undefined,
  more: readonly (string | null | undefined)[] = [],
): string | null {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [primary, ...more]) {
    const loc = collapse(raw);
    if (!loc || seen.has(loc.toLowerCase())) continue;
    seen.add(loc.toLowerCase());
    out.push(loc);
    if (out.length === 6) break;
  }
  return out.length ? out.join(" / ") : null;
}

/** ISO date or date-time string (or epoch milliseconds) to Date; null when missing or unreadable. */
export function parseDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** True for an absolute http(s) URL (Spec 00 §15.13). */
export function isHttpUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && HttpUrl.safeParse(value).success;
}
