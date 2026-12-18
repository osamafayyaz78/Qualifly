/**
 * IT-only filter, a line-for-line port of prototypes/it-filter.js (Spec 01 §7.7, Q17).
 * Works on the job TITLE only; descriptions of sales and marketing jobs mention "engineers", "APIs" and "AI"
 * all the time and would leak in. Parity with the prototype is tested on 3,000 real titles.
 */
import type { ItTrack } from "@qualifly/core";

// 1) Hard excludes: titles that contain IT words but are not IT jobs.
const EXCLUDE: readonly RegExp[] = [
  /\bproduct\s+marketing\b/i,
  /\bproduct\s+marketer\b/i,
  /\bproduct\s+counsel\b/i,
  /\bcounsel\b/i,
  /\b(brand|graphic|visual|motion|content|instructional|interior|fashion|creative)\s+designer\b/i,
  /\bdesigner,?\s+(brand|graphics?|marketing|motion)\b/i,
  /\bgraphics?\s*&\s*motion\b/i,
  /\b(account|sales)\s+(executive|director|manager|representative)\b/i,
  /\b(sdr|bdr|adr)\b/i,
  /\b(sales|business|account|partner)\s+development\b/i,
  /\bcustomer\s+(success|support|service|retention|implementation)\b/i,
  /\brecruit(er|ing)\b/i,
  /\btalent\b/i,
  /\b(payroll|accountant|accounting|controller|fp&a|finance)\b/i,
  /\bgeneral\s+application\b/i,
  /\btalent\s+community\b/i,
  /\bexpert\s+network\b/i,
  /\bfuture\s+(job\s+)?opportunities\b/i,
  /\b(seo|aeo|geo)\b/i,
  /\bgrowth\s+market/i,
  /\b(field|lifecycle|demand\s+gen\w*|partner|brand)\s+market/i,
  /\bcopywriter\b/i,
  /\bevents?\s+(planner|manager)\b/i,
  /\bcommunity\s+(events|programs)\b/i,
  /\bengagement\s+manager\b/i,
  /\bchannel\b/i,
  /\bpartner\s+programs?\b/i,
  /\brevenue\s+(operations|strategy|enablement)\b/i,
  /\bgtm\s+(insights|finance|people)\b/i,
];

// 2) Tracks, checked in order. First match wins.
const TRACKS: readonly (readonly [ItTrack, boolean, readonly RegExp[]])[] = [
  // leadership first so "Engineering Manager, Platform & DevOps" lands here, not in DevOps
  [
    "eng_leadership",
    true,
    [
      /\b(vp|vice\s+president|director|head|svp)\s*,?\s*(of\s+)?(engineering|technology|information\s+technology|infrastructure|cloud\s+infrastructure|platform|data|security|it)\b/i,
      /\b(software\s+)?engineering\s+(manager|director|lead)\b/i,
      /\b(platform|sdet|qa|data|ml|security|sre|devops)\s+(engineering\s+)?manager\b/i,
      /\bcto\b/i,
      /\bchief\s+technology\b/i,
    ],
  ],
  // pre-sales and customer-facing engineers before the generic engineer rules (adjacent, off by default)
  [
    "solutions_engineering",
    false,
    [
      /\b(solutions?|sales|pre[\s-]?sales|partner\s+solutions|customer|implementation|integrations?|success)\s+(engineer|engineering|architect)\b/i,
      /\btransformation\s+architect\b/i,
    ],
  ],
  [
    "security",
    true,
    [
      /\bsecurity\s+(engineer|architect|analyst|champion)\b/i,
      /\b(appsec|secops|devsecops|corpsec)\b/i,
      /\bpenetration\b/i,
      /\bpentest/i,
      /\bdetection\s*(&|and)?\s*\w*\s*engineer\b/i,
      /\bcyber\s*security\b/i,
      /\binfrastructure\s+security\b/i,
    ],
  ],
  [
    "devops_sre",
    true,
    [
      /\bsre\b/i,
      /\bsres\b/i,
      /\bsite\s+reliability\b/i,
      /\bdevops\b/i,
      /\bplatform\s+engineer/i,
      /\binfrastructure\s+engineer/i,
      /\bcloud\s+(engineer|architect|infrastructure)\b/i,
      /\bdatabase\s+reliability\b/i,
      /\breliability\s+engineer/i,
      /\b(ci|ci\/cd|build|release)\s+engineer\b/i,
      /\bkubernetes\b/i,
      /\bnetwork\s+engineer\b/i,
    ],
  ],
  [
    "qa_test",
    true,
    [
      /\bsdets?\b/i,
      /\bqa\b/i,
      /\bquality\s+(assurance|engineer|infrastructure)\b/i,
      /\btest(ing)?\s+(engineer|automation|lead|analyst)\b/i,
      /\bperformance\s+testing\b/i,
      /\btester\b/i,
    ],
  ],
  [
    "ml_ai",
    true,
    [
      /\bmachine\s+learning\b/i,
      /\bml\b/i,
      /\bmlops\b/i,
      /\bdata\s+scien/i,
      /\bresearch\s+(engineer|scientist)\b/i,
      /\bapplied\s+ai\b/i,
      /\bai\s+engineer\b/i,
      /\b(ai|llm|genai|agentic)\b[\w\s&/-]{0,20}\b(engineer|developer|architect)\b/i,
      /\bcomputer\s+vision\b/i,
      /\bnlp\b/i,
    ],
  ],
  [
    "data_engineering",
    true,
    [
      /\bdata\s+(engineer|architect|platform|infrastructure|systems)\b/i,
      /\banalytics\s+engineer/i,
      /\b(etl|bi)\s+(developer|engineer)\b/i,
      /\bdba\b/i,
      /\bdatabase\s+(engineer|administrator|developer)\b/i,
    ],
  ],
  [
    "mobile",
    true,
    [/\b(ios|android|mobile|react\s+native|flutter)\s+(engineer|developer|sde)\b/i, /\bmobile\s+engineer/i],
  ],
  [
    "frontend",
    true,
    [
      /\bfront[\s-]*end\b/i,
      /\bui\s+engineer\b/i,
      /\bdesign\s+engineer\b/i,
      /\bweb\s+engineer\b/i,
      /\breact\s+(developer|engineer)\b/i,
    ],
  ],
  ["fullstack", true, [/\bfull[\s-]*stack\b/i]],
  [
    "backend",
    true,
    [
      /\bback[\s-]*end\b/i,
      /\b(api|distributed\s+systems?|systems)\s+engineer/i,
      /\b(python|java|golang|go|node|rust|ruby|php|\.net|c\+\+|scala|elixir)\s+(developer|engineer)\b/i,
    ],
  ],
  [
    "product_design",
    true,
    [
      /\bproduct\s+design/i,
      /\bux\b/i,
      /\bui\/ux\b/i,
      /\buser\s+(experience|research)/i,
      /\binteraction\s+designer\b/i,
      /\bdesign\s+(systems|lead|director)\b/i,
      /\bhead\s+of\s+design\b/i,
      /^(senior\s+|sr\.?\s+|staff\s+|lead\s+|principal\s+|junior\s+)?designer\b/i,
    ],
  ],
  [
    "product_management",
    true,
    [
      /\bproduct\s+(manager|owner|lead|director|management)\b/i,
      /\b(head|vp|director|svp)\s*,?\s*(of\s+)?product\b/i,
      /\bgroup\s+product\b/i,
      /\btechnical\s+product\b/i,
    ],
  ],
  [
    "software_general",
    true,
    [
      /\bsoftware\s+(engineer|developer|development\s+engineer)/i,
      /\bsde\b/i,
      /\bsde[\s-]?(i{1,3}|[1-3])\b/i,
      /\bsr\.?\s*sde\b/i,
      /\bswe\b/i,
      /\b(staff|principal|lead|senior|sr\.?|founding)\s+engineer\b/i,
      /\bengineer\s*[-–:,]\s*(backend|platform|applied|ai|crm|full|front)/i,
      /\bdeveloper\b(?!\s+(advocate|relations|support|experience\s+manager))/i,
      /\bprogrammer\b/i,
      /^engineer\b/i,
      /\bforward[\s-]*deployed\s+(software\s+|backend\s+)?engineer\b/i,
    ],
  ],
  // adjacent (off by default)
  [
    "technical_support",
    false,
    [
      /\b(technical|developer|application)\s+support\b/i,
      /\bsupport\s+engineer\b/i,
      /\btechnical\s+(account\s+manager|integration\s+specialist|implementation\s+manager)\b/i,
    ],
  ],
  [
    "it_ops",
    false,
    [
      /\b(it|information\s+technology|systems)\s+(manager|specialist|engineer|administrator|support|lead)\b/i,
      /\bpeople\s+technology\b/i,
      /\bsysadmin\b/i,
    ],
  ],
  [
    "tpm_delivery",
    false,
    [
      /\btechnical\s+(program|project)\s+manager\b/i,
      /\b(program|project|delivery)\s+manager\b/i,
      /\bscrum\s+master\b/i,
    ],
  ],
  [
    "analytics",
    false,
    [
      /\b(data|product|business|bi|analytics)\s+analyst\b/i,
      /\bproduct\s+analytics\b/i,
      /\bsystems\s+analyst\b/i,
    ],
  ],
  [
    "devrel",
    false,
    [
      /\bdeveloper\s+(advocate|relations|evangelist)\b/i,
      /\bdevrel\b/i,
      /\b(ai|community)\s+(evangelist|advocate)\b/i,
      /\bopen\s+source\s+community\b/i,
    ],
  ],
];

/** Port of prototypes/it-filter.js (Spec 01 §7.7, Q17): title only, same tracks, same order, first match wins. */
export function itTrack(title: string | null | undefined): { track: ItTrack; core: boolean } | null {
  const t = String(title || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  // "Sales Engineer" / "Success Engineer" survive the sales/success excludes as adjacent roles;
  // "Technical Customer Success Manager" does not, because it matches no engineering track.
  const exclude = EXCLUDE.some((r) => r.test(t));
  for (const [track, core, regs] of TRACKS) {
    if (!regs.some((r) => r.test(t))) continue;
    if (exclude && track !== "solutions_engineering") return null;
    return { track, core };
  }
  return null;
}
