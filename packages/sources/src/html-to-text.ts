/**
 * HTML to plain text with line breaks (Spec 01 §7.7, Q14). No dependency, Web-safe.
 *
 * Greenhouse sends HTML-escaped HTML (`&lt;p&gt;`), so entities are decoded once before tags are handled,
 * and once more after tags are stripped.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  zwj: "",
  zwnj: "",
  shy: "",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  times: "×",
  divide: "÷",
  plusmn: "±",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  sect: "§",
  para: "¶",
  dagger: "†",
  rarr: "→",
  larr: "←",
  check: "✓",
  aacute: "á",
  agrave: "à",
  acirc: "â",
  auml: "ä",
  atilde: "ã",
  aring: "å",
  ccedil: "ç",
  eacute: "é",
  egrave: "è",
  ecirc: "ê",
  euml: "ë",
  iacute: "í",
  igrave: "ì",
  icirc: "î",
  iuml: "ï",
  ntilde: "ñ",
  oacute: "ó",
  ograve: "ò",
  ocirc: "ô",
  ouml: "ö",
  otilde: "õ",
  oslash: "ø",
  uacute: "ú",
  ugrave: "ù",
  ucirc: "û",
  uuml: "ü",
  szlig: "ß",
  Aacute: "Á",
  Eacute: "É",
  Ouml: "Ö",
  Uuml: "Ü",
  Auml: "Ä",
};

/** Decodes one level of entities: "&amp;lt;" becomes "&lt;", not "<". Unknown names are kept as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      if (code === 0xa0) return " ";
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

const TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\/?>/gi;

export function htmlToText(html: string): string {
  let s = decodeEntities(html);
  s = s
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|li|tr|ul|ol|table|section|article|header|footer|blockquote|pre)\s*>/gi, "\n")
    .replace(/<\/?h[1-6]\b[^>]*>/gi, "\n")
    .replace(/<hr\b[^>]*>/gi, "\n")
    .replace(/<\/(td|th)\s*>/gi, " ")
    .replace(TAG, "");
  // Some employers escape text more than twice (Bitwarden sends "&amp;amp;amp;"): keep decoding
  // until nothing changes, a few passes at most.
  for (let pass = 0; pass < 4; pass++) {
    const next = decodeEntities(s);
    if (next === s) break;
    s = next;
  }
  s = s
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v\u00a0\u2000-\u200a\u202f\u205f\u3000]+/g, " ")
    .replace(/[\u200b\ufeff]/g, "");

  const out: string[] = [];
  let pendingBlank = false;
  for (const raw of s.split("\n")) {
    const line = raw.trim();
    // An empty list item leaves a lone "-": treat it as an empty line.
    if (!line || line === "-") {
      if (out.length > 0) pendingBlank = true;
      continue;
    }
    // At most one blank line in a row; none between two bullets of the same list.
    const prev = out[out.length - 1];
    if (pendingBlank && !(line.startsWith("- ") && prev?.startsWith("- "))) out.push("");
    pendingBlank = false;
    out.push(line);
  }
  return out.join("\n");
}
