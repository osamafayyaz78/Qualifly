// First company seed list for Qualifly. Every board below answered its public API on 12 Dec 2026.
// provider codes: gh = Greenhouse, ash = Ashby, lev = Lever, wk = Workable
// The full seed list (500–1,000 companies) is built in week 1; see docs/DATA_SOURCES.md.

export const SEED_BOARDS = [
  { name: 'AssemblyAI', provider: 'gh', slug: 'assemblyai' },
  { name: 'Automattic', provider: 'gh', slug: 'automatticcareers' },
  { name: 'Cinder', provider: 'ash', slug: 'cinder' },
  { name: 'CloudTalk', provider: 'wk', slug: 'cloudtalk' },
  { name: 'Constructor', provider: 'ash', slug: 'constructor' },
  { name: 'Customer.io', provider: 'gh', slug: 'customerio' },
  { name: 'Goodnotes', provider: 'gh', slug: 'goodnotes' },
  { name: 'Help Scout', provider: 'ash', slug: 'helpscout' },
  { name: 'HighLevel', provider: 'lev', slug: 'gohighlevel' },
  { name: 'Hightouch', provider: 'ash', slug: 'hightouch' },
  { name: 'HopSkipDrive', provider: 'gh', slug: 'hopskipdrive' },
  { name: 'Invisible Technologies', provider: 'gh', slug: 'invisibletech' },
  { name: 'Kalepa', provider: 'gh', slug: 'kalepa' },
  { name: 'Kinsta', provider: 'lev', slug: 'kinsta' },
  { name: 'Kit (formerly ConvertKit)', provider: 'ash', slug: 'kit' },
  { name: 'Kong', provider: 'ash', slug: 'kong' },
  { name: 'Lokalise', provider: 'gh', slug: 'lokalise' },
  { name: 'MagicSchool AI', provider: 'ash', slug: 'magicschool' },
  { name: 'Metabase', provider: 'lev', slug: 'metabase' },
  { name: 'Natter', provider: 'ash', slug: 'natter' },
  { name: 'Oyster', provider: 'ash', slug: 'oyster' },
  { name: 'Paymentology', provider: 'ash', slug: 'paymentology' },
  { name: 'Phantom', provider: 'ash', slug: 'phantom' },
  { name: 'Postscript', provider: 'gh', slug: 'postscript' },
  { name: 'Pulumi', provider: 'gh', slug: 'pulumicorporation' },
  { name: 'Quo (formerly OpenPhone)', provider: 'ash', slug: 'quo' },
  { name: 'Quora', provider: 'ash', slug: 'quora' },
  { name: 'Remote', provider: 'gh', slug: 'remote' }, // verify this board belongs to Remote.com
  { name: 'RevenueCat', provider: 'ash', slug: 'revenuecat' },
  { name: 'Runway', provider: 'ash', slug: 'runway' },
  { name: 'Sourcegraph', provider: 'gh', slug: 'sourcegraph91' },
  { name: 'Supermove', provider: 'lev', slug: 'supermove' },
  { name: 'Synthesia', provider: 'ash', slug: 'synthesia' },
  { name: 'TestGorilla', provider: 'ash', slug: 'testgorilla' },
  { name: 'Zapier', provider: 'ash', slug: 'zapier' },
];

// Answered the Workable API with 0 open jobs on 12 Dec 2026. Re-check weekly; drop after a month empty.
export const WATCH_WORKABLE = ['codesignal', 'keelvar', 'maze', 'xiatech', 'june', 'doist', 'mailerlite', 'xteam', 'toggl', 'duckduckgo'];

// No public ATS API found (own careers page, Teamtailor, or API turned off). Skipped for now.
export const NO_PUBLIC_API = [
  'Edge & Node', 'Gumroad', 'Hypotenuse Labs', 'Parasol', 'Springbig', 'Sumsub', 'Trust Machines', 'Coverflex',
  'SafetyWing', 'DataMilk', 'Whitespectre', 'Metal Toad', 'Swiftly', 'Sketch', 'OnTheGoSystems', 'Prisma',
  'Superhuman (formerly Grammarly)',
];

// Talent marketplaces and staffing firms. Index only with is_staffing = true.
export const STAFFING = ['Crossover', 'X-Team', 'Lemon.io', 'Uplers', 'Remote Workmate', 'Arc.dev'];
