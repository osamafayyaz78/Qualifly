/**
 * Place names, languages, currencies and time zones → codes (Spec 02 §7.6, Q6b). Static tables, no dependency:
 * the LLM copies places as written and this code maps them. Anything not in a table maps to `null`, which the
 * caller treats as a mapping failure: nothing is ever guessed.
 *
 * Deliberately NOT mapped because the words are ambiguous: "Europe" (EU? EEA? geographic Europe?), "LATAM"-adjacent
 * words such as "South America", "Asia", a bare "$", "dollars", "pounds", "rupees", "kr", "IST", "AST", "BST".
 * Such items go to review, and a human decision lands in overrides.json.
 */
import type { Region } from "@qualifly/core";
import { COUNTRY_NAMES, CURRENCY_NAMES, LANGUAGE_NAMES } from "./places-data";

/** Lower-case, no accents, "&" → "and", no dots or apostrophes, single spaces, no leading "the". */
export function placeKey(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[.'’`]/g, "")
    .replace(/[^\p{L}\p{N}$€£¥₹₩₪₱₦₺₽₴]+/gu, " ")
    .trim()
    .replace(/^the /, "")
    .replace(/\s+/g, " ");
}

function buildIndex(entries: Iterable<readonly [string, readonly string[]]>): Map<string, string> {
  const index = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const [code, names] of entries) {
    for (const name of names) {
      const k = placeKey(name);
      if (!k || ambiguous.has(k)) continue;
      const prev = index.get(k);
      if (prev && prev !== code) {
        index.delete(k);
        ambiguous.add(k);
        continue;
      }
      index.set(k, code);
    }
  }
  return index;
}

// ---------------------------------------------------------------------------------------------------------------
// Countries (ISO 3166-1 alpha-2)

const COUNTRY_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  // Misspellings seen in production (21 Dec 2026).
  ["IL", ["Isreal"]],
  [
    "US",
    [
      "USA",
      "U.S.",
      "U.S.A.",
      "US of A",
      "United States of America",
      "America",
      "the States",
      "United States (US)",
      "Estados Unidos",
      // Misspellings seen in real forms (live eval, 20 Dec 2026).
      "Unite States",
      "Untied States",
    ],
  ],
  ["GB", ["UK", "U.K.", "Great Britain", "Britain", "England", "Scotland", "Wales", "Northern Ireland"]],
  ["AE", ["UAE", "U.A.E.", "Emirates"]],
  ["NL", ["Holland", "The Netherlands"]],
  ["CZ", ["Czech Republic"]],
  ["TR", ["Turkey", "Turkiye"]],
  ["KR", ["Korea", "Republic of Korea", "Korea, Republic of", "Korea (South)"]],
  ["KP", ["DPRK", "North Korea (DPRK)", "Korea (North)", "Democratic People's Republic of Korea"]],
  ["RU", ["Russian Federation"]],
  ["IR", ["Iran, Islamic Republic of", "Islamic Republic of Iran"]],
  ["SY", ["Syrian Arab Republic"]],
  ["VN", ["Viet Nam"]],
  ["LA", ["Lao PDR", "Lao People's Democratic Republic"]],
  ["BN", ["Brunei Darussalam"]],
  ["MM", ["Myanmar", "Burma"]],
  ["CD", ["Democratic Republic of the Congo", "DR Congo", "DRC", "Congo-Kinshasa"]],
  ["CG", ["Republic of the Congo", "Congo-Brazzaville", "Congo"]],
  ["CI", ["Ivory Coast", "Cote d'Ivoire"]],
  ["PS", ["Palestine", "State of Palestine"]],
  ["VA", ["Holy See", "Vatican"]],
  ["SZ", ["Swaziland"]],
  ["MK", ["Macedonia", "Republic of North Macedonia"]],
  ["CV", ["Cabo Verde"]],
  ["TL", ["East Timor"]],
  ["HK", ["Hong Kong", "Hong Kong SAR"]],
  ["MO", ["Macao", "Macau"]],
  ["TW", ["Taiwan, Province of China", "Republic of China (Taiwan)"]],
  ["BO", ["Bolivia, Plurinational State of"]],
  ["VE", ["Venezuela, Bolivarian Republic of"]],
  ["TZ", ["Tanzania, United Republic of"]],
  ["MD", ["Moldova, Republic of", "Republic of Moldova"]],
  ["FM", ["Micronesia, Federated States of"]],
  ["BA", ["Bosnia", "Bosnia-Herzegovina"]],
  ["XK", ["Kosovo"]],
  ["MX", ["Mexico", "México"]],
  ["CN", ["People's Republic of China", "PRC", "Mainland China"]],
  ["IE", ["Republic of Ireland", "Eire"]],
  ["BS", ["The Bahamas"]],
  ["GM", ["The Gambia"]],
];

/** ISO 3166-1 alpha-3 codes that turn up in forms. */
const COUNTRY_ALPHA3: Record<string, string> = {
  USA: "US",
  GBR: "GB",
  CAN: "CA",
  DEU: "DE",
  FRA: "FR",
  ESP: "ES",
  ITA: "IT",
  NLD: "NL",
  IRL: "IE",
  POL: "PL",
  PRT: "PT",
  AUS: "AU",
  NZL: "NZ",
  IND: "IN",
  PAK: "PK",
  BRA: "BR",
  MEX: "MX",
  ARG: "AR",
  COL: "CO",
  JPN: "JP",
  SGP: "SG",
  ISR: "IL",
  CHE: "CH",
  SWE: "SE",
  NOR: "NO",
  DNK: "DK",
  FIN: "FI",
  // More codes, added after the first full production run (21 Dec 2026: "GRC").
  AUT: "AT",
  BEL: "BE",
  GRC: "GR",
  CZE: "CZ",
  SVK: "SK",
  HUN: "HU",
  ROU: "RO",
  BGR: "BG",
  HRV: "HR",
  SVN: "SI",
  SRB: "RS",
  UKR: "UA",
  LTU: "LT",
  LVA: "LV",
  EST: "EE",
  LUX: "LU",
  ISL: "IS",
  CYP: "CY",
  MLT: "MT",
  TUR: "TR",
  ARE: "AE",
  SAU: "SA",
  QAT: "QA",
  EGY: "EG",
  ZAF: "ZA",
  NGA: "NG",
  KEN: "KE",
  MAR: "MA",
  CHN: "CN",
  HKG: "HK",
  TWN: "TW",
  KOR: "KR",
  PHL: "PH",
  VNM: "VN",
  THA: "TH",
  MYS: "MY",
  IDN: "ID",
  BGD: "BD",
  LKA: "LK",
  CHL: "CL",
  PER: "PE",
  URY: "UY",
  CRI: "CR",
};

const ASSIGNED_COUNTRIES = new Set(COUNTRY_NAMES.map(([code]) => code));

const COUNTRY_INDEX = (() => {
  const all: Array<readonly [string, readonly string[]]> = [...COUNTRY_NAMES, ...COUNTRY_ALIASES];
  // "St. Kitts & Nevis" → also "Saint Kitts and Nevis".
  for (const [code, names] of COUNTRY_NAMES) {
    const saints = names.filter((n) => /^St\. /.test(n)).map((n) => n.replace(/^St\. /, "Saint "));
    if (saints.length) all.push([code, saints]);
    // "Hong Kong SAR China" → "Hong Kong"; "Congo - Kinshasa" kept as is.
  }
  return buildIndex(all);
})();

/**
 * Country name, alias, native name, or exact ISO code ("US", "UK", "USA") → ISO 3166-1 alpha-2.
 * Ambiguous tokens (see isAmbiguousPlace: "CA", "IN", "DE", "Georgia", …) return null: never a silent guess.
 */
export function countryCode(text: string): string | null {
  if (isAmbiguousPlace(text)) return null;
  return countryCodeUnchecked(text);
}

function countryCodeUnchecked(text: string): string | null {
  const raw = text.trim();
  if (/^[A-Z]{2}$/.test(raw)) {
    if (raw === "UK") return "GB";
    return ASSIGNED_COUNTRIES.has(raw) ? raw : null;
  }
  const alpha3 = COUNTRY_ALPHA3[raw.replace(/\./g, "")];
  if (alpha3) return alpha3;
  return COUNTRY_INDEX.get(placeKey(raw)) ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// Regions

const REGION_ALIASES: ReadonlyArray<readonly [Region, readonly string[]]> = [
  ["EU", ["EU", "E.U.", "European Union", "EU member states", "EU countries", "European Union countries"]],
  ["EEA", ["EEA", "European Economic Area", "EEA countries"]],
  ["UK", ["UK", "U.K.", "United Kingdom"]],
  ["NA", ["NA", "North America", "North American", "NORAM", "NAMER", "Americas", "the Americas"]],
  ["LATAM", ["LATAM", "LatAm", "Latin America", "Latin American", "Latin America and the Caribbean", "LAC"]],
  ["APAC", ["APAC", "Asia Pacific", "Asia-Pacific", "Asia/Pacific", "APJ", "Asia Pacific region"]],
  ["EMEA", ["EMEA", "Europe, Middle East and Africa", "Europe, the Middle East and Africa"]],
  ["MENA", ["MENA", "Middle East and North Africa", "Middle East & North Africa"]],
  [
    "WORLDWIDE",
    [
      "worldwide",
      "anywhere",
      "anywhere in the world",
      "globally",
      "global",
      "world",
      "remote worldwide",
      "any country",
      "any location",
      "all countries",
      "everywhere",
    ],
  ],
];

const REGION_INDEX = buildIndex(REGION_ALIASES);

export function regionCode(text: string): Region | null {
  return (REGION_INDEX.get(placeKey(text)) as Region | undefined) ?? null;
}

/** Member states, for work authorization stated for a whole bloc ("authorized to work in the EU"). */
export const EU_COUNTRIES: readonly string[] =
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" ");
export const EEA_COUNTRIES: readonly string[] = [...EU_COUNTRIES, "IS", "LI", "NO"];

// ---------------------------------------------------------------------------------------------------------------
// Subdivisions (ISO 3166-2): US states and territories, Canadian provinces and territories, UK nations

const US_STATES: ReadonlyArray<readonly [string, string]> = [
  ["AL", "Alabama"],
  ["AK", "Alaska"],
  ["AZ", "Arizona"],
  ["AR", "Arkansas"],
  ["CA", "California"],
  ["CO", "Colorado"],
  ["CT", "Connecticut"],
  ["DE", "Delaware"],
  ["DC", "District of Columbia"],
  ["FL", "Florida"],
  ["GA", "Georgia"],
  ["HI", "Hawaii"],
  ["ID", "Idaho"],
  ["IL", "Illinois"],
  ["IN", "Indiana"],
  ["IA", "Iowa"],
  ["KS", "Kansas"],
  ["KY", "Kentucky"],
  ["LA", "Louisiana"],
  ["ME", "Maine"],
  ["MD", "Maryland"],
  ["MA", "Massachusetts"],
  ["MI", "Michigan"],
  ["MN", "Minnesota"],
  ["MS", "Mississippi"],
  ["MO", "Missouri"],
  ["MT", "Montana"],
  ["NE", "Nebraska"],
  ["NV", "Nevada"],
  ["NH", "New Hampshire"],
  ["NJ", "New Jersey"],
  ["NM", "New Mexico"],
  ["NY", "New York"],
  ["NC", "North Carolina"],
  ["ND", "North Dakota"],
  ["OH", "Ohio"],
  ["OK", "Oklahoma"],
  ["OR", "Oregon"],
  ["PA", "Pennsylvania"],
  ["RI", "Rhode Island"],
  ["SC", "South Carolina"],
  ["SD", "South Dakota"],
  ["TN", "Tennessee"],
  ["TX", "Texas"],
  ["UT", "Utah"],
  ["VT", "Vermont"],
  ["VA", "Virginia"],
  ["WA", "Washington"],
  ["WV", "West Virginia"],
  ["WI", "Wisconsin"],
  ["WY", "Wyoming"],
  // Territories (also ISO 3166-1 countries of their own).
  ["AS", "American Samoa"],
  ["GU", "Guam"],
  ["MP", "Northern Mariana Islands"],
  ["PR", "Puerto Rico"],
  ["UM", "United States Minor Outlying Islands"],
  ["VI", "U.S. Virgin Islands"],
];

const CA_PROVINCES: ReadonlyArray<readonly [string, string, ...string[]]> = [
  ["AB", "Alberta", "Alta"],
  ["BC", "British Columbia", "B.C."],
  ["MB", "Manitoba", "Man"],
  ["NB", "New Brunswick"],
  ["NL", "Newfoundland and Labrador", "Newfoundland", "Nfld"],
  ["NS", "Nova Scotia"],
  ["NT", "Northwest Territories", "NWT"],
  ["NU", "Nunavut"],
  ["ON", "Ontario", "Ont"],
  ["PE", "Prince Edward Island", "PEI", "P.E.I."],
  ["QC", "Quebec", "Québec", "PQ"],
  ["SK", "Saskatchewan", "Sask"],
  ["YT", "Yukon", "Yukon Territory"],
];

const UK_NATIONS: ReadonlyArray<readonly [string, string]> = [
  ["ENG", "England"],
  ["SCT", "Scotland"],
  ["WLS", "Wales"],
  ["NIR", "Northern Ireland"],
];

const SUBDIVISION_EXTRA: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["US-DC", ["Washington, D.C.", "Washington DC", "D.C.", "Washington D.C"]],
  ["US-VI", ["US Virgin Islands", "United States Virgin Islands", "Virgin Islands (US)"]],
  ["US-CA", ["Calif"]],
  ["US-MA", ["Mass"]],
  ["US-WA", ["Washington State", "Washington state"]],
  ["US-NY", ["New York State", "NY State"]],
];

const SUBDIVISION_INDEX = buildIndex([
  ...US_STATES.map(([c, name]) => [`US-${c}`, [name]] as const),
  ...CA_PROVINCES.map(([c, ...names]) => [`CA-${c}`, names] as const),
  ...UK_NATIONS.map(([c, name]) => [`GB-${c}`, [name]] as const),
  ...SUBDIVISION_EXTRA,
]);
const US_CODES = new Set(US_STATES.map(([c]) => c));
const CA_CODES = new Set(CA_PROVINCES.map(([c]) => c));

/**
 * US state or territory, Canadian province or territory, or UK nation → ISO 3166-2 ("US-CA", "CA-ON", "GB-SCT").
 * Two-letter postal codes are accepted when written in capitals ("CA" here is California, never Canada).
 * A trailing country ("Texas, USA", "Ontario, Canada") is allowed when it agrees.
 */
export function subdivisionCode(text: string): string | null {
  let raw = text.trim();
  let country: string | null = null;
  const comma = raw.match(/^(.*?),\s*([^,]+)$/);
  if (comma?.[1] && comma[2]) {
    const c = countryCode(comma[2]);
    if (c) {
      country = c;
      raw = comma[1].trim();
    }
  }
  const postal = raw.replace(/\./g, "");
  let code: string | null = null;
  if (/^[A-Z]{2}$/.test(postal)) {
    if (country === "CA" && CA_CODES.has(postal)) code = `CA-${postal}`;
    else if ((country === null || country === "US") && US_CODES.has(postal)) code = `US-${postal}`;
    else if (country === null && CA_CODES.has(postal)) code = `CA-${postal}`;
  } else {
    code = SUBDIVISION_INDEX.get(placeKey(raw)) ?? null;
  }
  if (code && country && subdivisionCountry(code) !== country) return null;
  return code;
}

/** "US-CA" → "US". */
export function subdivisionCountry(code: string): string {
  return code.slice(0, 2);
}

/** Two-letter tokens that are both an ISO country code and a US state or Canadian province code. */
export const AMBIGUOUS_CODES: ReadonlySet<string> = new Set(
  [...US_CODES, ...CA_CODES].filter(
    (c) =>
      ASSIGNED_COUNTRIES.has(c) &&
      c !== "PR" &&
      c !== "GU" &&
      c !== "AS" &&
      c !== "VI" &&
      c !== "MP" &&
      c !== "UM",
  ),
);

/**
 * True for a token that names two different places (Spec 02 review, item 8): an upper-case two-letter code that is
 * both a country and a US/CA subdivision ("CA" Canada/California, "IN" India/Indiana, "DE" Germany/Delaware), or a
 * name that is both a country and a state of another country ("Georgia"). US territories ("Puerto Rico", "PR") are
 * the same place either way and are not ambiguous. UK nations map to GB either way.
 */
export function isAmbiguousPlace(text: string): boolean {
  const raw = text.trim().replace(/\./g, "");
  if (/^[A-Z]{2}$/.test(raw)) return AMBIGUOUS_CODES.has(raw);
  const key = placeKey(text);
  const country = COUNTRY_INDEX.get(key);
  const sub = SUBDIVISION_INDEX.get(key);
  if (!country || !sub) return false;
  return subdivisionCountry(sub) !== country && sub.slice(3) !== country;
}

// ---------------------------------------------------------------------------------------------------------------
// Languages (ISO 639-1)

const LANGUAGE_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["zh", ["Mandarin", "Mandarin Chinese", "Chinese (Mandarin)", "Putonghua", "Chinese Mandarin"]],
  ["fa", ["Farsi"]],
  ["pt", ["Brazilian Portuguese", "Portuguese (Brazil)", "European Portuguese"]],
  ["es", ["Castilian", "Latin American Spanish", "Spanish (Latin America)"]],
  ["nl", ["Flemish"]],
  ["bn", ["Bengali"]],
  ["he", ["Hebrew", "Ivrit"]],
  ["no", ["Norwegian"]],
  ["el", ["Greek", "Modern Greek"]],
  ["sw", ["Kiswahili"]],
  ["ms", ["Bahasa Malaysia", "Bahasa Melayu"]],
  ["id", ["Bahasa Indonesia", "Bahasa"]],
  ["en", ["Business English", "English (US)", "American English", "British English"]],
  ["fr", ["Canadian French", "French (Canada)"]],
  ["de", ["Swiss German"]],
  ["ar", ["Modern Standard Arabic"]],
];

const LANGUAGE_INDEX = buildIndex([...LANGUAGE_NAMES, ...LANGUAGE_ALIASES]);
const LANGUAGE_CODES = new Set(LANGUAGE_NAMES.map(([c]) => c));

/** Language name (English or native) or ISO 639-1 code → ISO 639-1. "Cantonese" has no 639-1 code: null. */
export function languageCode(text: string): string | null {
  const raw = text.trim();
  if (/^[a-z]{2}$/.test(raw) && LANGUAGE_CODES.has(raw)) return raw;
  return LANGUAGE_INDEX.get(placeKey(raw)) ?? null;
}

/** English names of every language in the table, for the description pre-filter (§7.5). */
export const LANGUAGE_ENGLISH_NAMES: readonly string[] = [
  ...new Set(LANGUAGE_NAMES.map(([, names]) => names[0] as string).filter((n) => /^[A-Za-z ]+$/.test(n))),
  "Mandarin",
  "Farsi",
  "Bengali",
];

// ---------------------------------------------------------------------------------------------------------------
// Currencies (ISO 4217)

const CURRENCY_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["USD", ["US$", "U.S. dollars", "US dollars", "USD$", "U.S. dollar", "American dollars"]],
  ["EUR", ["€", "euro", "euros", "EUR€"]],
  ["GBP", ["£", "pounds sterling", "pound sterling", "sterling", "British pounds", "GBP£"]],
  ["CAD", ["C$", "CA$", "CAD$", "Canadian dollars"]],
  ["AUD", ["A$", "AU$", "AUD$", "Australian dollars"]],
  ["NZD", ["NZ$", "New Zealand dollars"]],
  ["SGD", ["S$", "SG$", "Singapore dollars"]],
  ["HKD", ["HK$", "Hong Kong dollars"]],
  ["MXN", ["MX$", "Mexican pesos"]],
  ["BRL", ["R$", "reais", "Brazilian reais"]],
  ["INR", ["₹", "Indian rupees", "INR₹"]],
  ["PKR", ["Pakistani rupees"]],
  ["JPY", ["yen", "Japanese yen"]],
  ["CNY", ["yuan", "RMB", "renminbi", "Chinese yuan"]],
  ["KRW", ["₩", "Korean won", "South Korean won"]],
  ["ILS", ["₪", "shekels", "NIS", "new Israeli shekels"]],
  ["PHP", ["₱", "Philippine pesos"]],
  ["NGN", ["₦", "naira"]],
  ["TRY", ["₺", "Turkish lira"]],
  ["RUB", ["₽", "rubles", "roubles"]],
  ["UAH", ["₴", "hryvnia"]],
  ["PLN", ["zł", "zloty", "złoty", "Polish zloty"]],
  ["CHF", ["Swiss francs"]],
  ["SEK", ["Swedish kronor", "Swedish krona"]],
  ["NOK", ["Norwegian kroner", "Norwegian krone"]],
  ["DKK", ["Danish kroner", "Danish krone"]],
  ["ZAR", ["rand", "South African rand"]],
];

const CURRENCY_INDEX = buildIndex([...CURRENCY_NAMES, ...CURRENCY_ALIASES]);
const CURRENCY_CODES = new Set(CURRENCY_NAMES.map(([c]) => c));

/** Currency code, symbol or name → ISO 4217. A bare "$" is ambiguous (USD, CAD, AUD, …): null. */
export function currencyCode(text: string): string | null {
  const raw = text.trim();
  if (/^[A-Za-z]{3}$/.test(raw) && CURRENCY_CODES.has(raw.toUpperCase())) return raw.toUpperCase();
  return CURRENCY_INDEX.get(placeKey(raw)) ?? CURRENCY_INDEX.get(raw) ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// Time zones (IANA)

const US_ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"];
const EUROPE_ZONES = ["Europe/London", "Europe/Paris", "Europe/Athens"];

const TIMEZONE_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  [
    "America/New_York",
    [
      "ET",
      "EST",
      "EDT",
      "Eastern",
      "Eastern Time",
      "US Eastern",
      "Eastern Standard Time",
      // Wordings seen in real forms (live eval, 20 Dec 2026).
      "Eastern Time Zone",
      "Eastern Time Zone (EST)",
      "Eastern Time (ET)",
      "Eastern Time (EST)",
      "US Eastern Time",
      "US Eastern Time Zone",
    ],
  ],
  [
    "America/Chicago",
    [
      "CT",
      "CST",
      "CDT",
      "Central",
      "Central Time",
      "US Central",
      "Central Standard Time",
      "Central Time (CT)",
    ],
  ],
  [
    "America/Denver",
    ["MT", "MST", "MDT", "Mountain", "Mountain Time", "US Mountain", "Mountain Standard Time"],
  ],
  [
    "America/Los_Angeles",
    ["PT", "PST", "PDT", "Pacific", "Pacific Time", "US Pacific", "Pacific Standard Time"],
  ],
  ["America/Anchorage", ["AKST", "AKDT", "Alaska Time"]],
  ["Pacific/Honolulu", ["HST", "Hawaii Time"]],
  ["America/Halifax", ["Atlantic Time", "ADT"]],
  ["America/St_Johns", ["NST", "NDT", "Newfoundland Time"]],
  [
    "Etc/UTC",
    ["UTC", "GMT", "Z", "Zulu", "Coordinated Universal Time", "Greenwich Mean Time", "UTC+0", "GMT+0"],
  ],
  ["Europe/London", ["UK time", "British time", "London time", "UK", "UK hours", "United Kingdom time"]],
  ["Europe/Lisbon", ["WET", "WEST", "Western European Time"]],
  [
    "Europe/Paris",
    ["CET", "CEST", "Central European Time", "Central European Summer Time", "Central European Time (CET)"],
  ],
  ["Europe/Athens", ["EET", "EEST", "Eastern European Time"]],
  ["Europe/Moscow", ["MSK", "Moscow Time"]],
  ["Asia/Dubai", ["GST", "Gulf Standard Time"]],
  ["Asia/Karachi", ["PKT", "Pakistan Standard Time"]],
  ["Asia/Singapore", ["SGT", "Singapore Time"]],
  ["Asia/Hong_Kong", ["HKT"]],
  ["Asia/Tokyo", ["JST", "Japan Standard Time"]],
  ["Asia/Seoul", ["KST", "Korea Standard Time"]],
  ["Asia/Jakarta", ["WIB"]],
  ["Australia/Sydney", ["AEST", "AEDT", "Australian Eastern Time"]],
  ["Australia/Perth", ["AWST", "Australian Western Time"]],
  ["Australia/Adelaide", ["ACST", "ACDT"]],
  ["Pacific/Auckland", ["NZST", "NZDT", "New Zealand Time"]],
  ["America/Sao_Paulo", ["BRT", "Brasilia Time"]],
  ["America/Argentina/Buenos_Aires", ["ART", "Argentina Time"]],
  ["Africa/Johannesburg", ["SAST"]],
  ["Africa/Lagos", ["WAT"]],
  ["Africa/Nairobi", ["EAT"]],
  ["Africa/Maputo", ["CAT"]],
];

/** Words for a set of zones. */
const TIMEZONE_GROUPS: ReadonlyArray<readonly [readonly string[], readonly string[]]> = [
  [
    US_ZONES,
    [
      "US",
      "U.S.",
      "USA",
      "United States",
      "US time zones",
      "U.S. time zones",
      "US timezones",
      "United States time zones",
      "continental US",
      "continental US time zones",
      "North American time zones",
      "US business hours",
      "American time zones",
      "US working hours",
      "US hours",
      "US time",
    ],
  ],
  [EUROPE_ZONES, ["European time zones", "European timezones", "Europe time zones"]],
];

const TIMEZONE_INDEX = buildIndex(TIMEZONE_ALIASES);
const TIMEZONE_GROUP_INDEX = new Map<string, readonly string[]>();
for (const [zones, names] of TIMEZONE_GROUPS)
  for (const n of names) TIMEZONE_GROUP_INDEX.set(placeKey(n), zones);

function isIanaZone(name: string): boolean {
  if (!/^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/**
 * Time-zone abbreviation, name, whole-hour UTC offset or IANA name → IANA names. "US time zones" expands to the
 * four continental US zones. Unknown or ambiguous (e.g. "IST") → null.
 */
export function timezoneNames(text: string): string[] | null {
  const raw = text.trim();
  const offset = raw.match(/^(?:UTC|GMT)\s*([+\-−])\s*(\d{1,2})(?::?(\d{2}))?$/i);
  if (offset) {
    const hours = Number(offset[2]);
    const minutes = Number(offset[3] ?? "0");
    if (minutes !== 0) return null;
    const sign = offset[1] === "+" ? 1 : -1;
    if (hours === 0) return ["Etc/UTC"];
    if (hours > 14 || (sign < 0 && hours > 12)) return null;
    // POSIX-style Etc zones have the sign inverted: UTC+5 is Etc/GMT-5.
    return [`Etc/GMT${sign > 0 ? "-" : "+"}${hours}`];
  }
  const group = TIMEZONE_GROUP_INDEX.get(placeKey(raw));
  if (group) return [...group];
  const alias = TIMEZONE_INDEX.get(placeKey(raw)) ?? TIMEZONE_INDEX.get(raw);
  if (alias) return [alias];
  if (isIanaZone(raw)) return [raw];
  return null;
}
