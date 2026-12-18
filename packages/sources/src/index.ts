/**
 * @qualifly/sources (Spec 01): job-board connectors, the polite HTTP client, the IT filter, and the crawl,
 * seed and retention entry points. Web-safe: no Node-only imports outside contract-check.ts and tests.
 */
export { CONNECTORS, parseGreenhouseQuestions } from "./connectors";
export {
  type BoardCounts,
  type BoardOutcome,
  type CrawlDeps,
  type CrawlOptions,
  type CrawlStats,
  crawlAll,
  crawlBoard,
  describeError,
  MAX_FAILED_BOARD_SHARE,
  snapshotKey,
  summarizeOutcomes,
  tooManyBoardsFailed,
} from "./crawl";
export { contentHash, questionSetHash, questionTextHash, sha256Hex } from "./hash";
export { decodeEntities, htmlToText } from "./html-to-text";
export {
  BoardFetchError,
  type BoardFetchErrorKind,
  buildUserAgent,
  createHttpClient,
  DEFAULT_HOST_POLICIES,
  DEFAULT_HOST_POLICY,
  type HostPolicy,
  type HttpClient,
  type HttpClientOptions,
} from "./http";
export { itTrack } from "./it-filter";
export { collapse, joinLocations, normalizeEmploymentType, remoteFromText } from "./normalize";
export { DESCRIPTION_RETENTION_DAYS, runRetention } from "./retention";
export { parseSeed, SEED_COMPANIES, SeedEntry, seedCompanies } from "./seed";
export { MAX_CONSECUTIVE_FAILURES } from "./sync";
export type { BoardResult, Company, Connector, QuestionOption, SourceJob, SourceQuestion } from "./types";
