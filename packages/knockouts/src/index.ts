/**
 * @qualifly/knockouts (Spec 02): turns stored application questions and descriptions into core Conditions.
 * The LLM structures text; code decides (skip list, place mapping, quote checks, confidence routing, precedence,
 * budgets). Web-safe: no Node-only imports (overrides.json is a static JSON import), so Spec 06 can call
 * classifyQuestion from a Worker.
 */
export {
  classifyQuestion,
  countQuestion,
  type DecideContext,
  decideContext,
  decideQuestion,
  MAX_ATTEMPTS,
  type QuestionDecision,
  type QuestionOutcome,
} from "./classify-question";
export {
  countDescription,
  type DescriptionDecision,
  type DescriptionOutcome,
  decideDescription,
  descriptionTextHash,
  type ExtractContext,
  extractDescription,
  type PostingRow,
  type RequirementDecision,
  storeDescriptionDecision,
} from "./extract-description";
export {
  type DetectedLanguage,
  detectLanguage,
  ENGLISH_FUNCTION_WORDS,
  ENGLISH_MIN_SHARE,
  englishShare,
  LANGUAGE_MIN_WORDS,
  LANGUAGE_SAMPLE_WORDS,
} from "./language";
export { type MapContext, type MapResult, mapConditions, mapQuestionResult } from "./map-conditions";
export {
  applyOverrides,
  DESCRIPTION_PROMPT_VERSION,
  describeConditions,
  detectLanguages,
  limitedClient,
  listNeedsReview,
  MAX_EXTRACTION_ATTEMPTS,
  type NeedsReviewItem,
  type NormalizeOptions,
  type NormalizeStats,
  normalizeAll,
  QUESTION_PROMPT_VERSION,
  resetForReclassify,
} from "./normalize";
export {
  indexOverrides,
  loadOverrides,
  Override,
  overrideConditions,
  overrideKey,
  parseOverrides,
} from "./overrides";
export {
  countryCode,
  currencyCode,
  EEA_COUNTRIES,
  EU_COUNTRIES,
  languageCode,
  placeKey,
  regionCode,
  subdivisionCode,
  subdivisionCountry,
  timezoneNames,
} from "./places";
export {
  loadPostingConditions,
  type PostingConditionItem,
  type PostingConditions,
} from "./posting-conditions";
export {
  collapseWhitespace,
  findQuote,
  isRequirementCandidate,
  normalizeQuote,
  PREFILTER_MAX_CHARS,
  PREFILTER_MAX_SENTENCES,
  type PrefilterResult,
  prefilter,
  REQUIREMENT_PATTERNS,
  splitSentences,
} from "./prefilter";
export {
  DESCRIPTION_SYSTEM_PROMPT,
  renderDescriptionPrompt,
  renderSentencePrompt,
} from "./prompts/description";
export {
  MAX_OPTIONS,
  QUESTION_SYSTEM_PROMPT,
  type QuestionPromptInput,
  renderQuestionPrompt,
} from "./prompts/question";
export {
  RawCondition,
  RawDescriptionResult,
  RawPlaces,
  RawQuestionResult,
  type RawRequirement,
} from "./raw-schema";
export {
  matchSkipList,
  SCREENING_VETO,
  SKIP_FIELD_TYPES,
  SKIP_PATTERNS,
  type SkipCategory,
  type SkipPattern,
} from "./skip-list";
export {
  type Counters,
  countMappingError,
  emptyCounters,
  type ItemDecision,
  isBudgetStop,
  isCallFailure,
  type NormalizeDeps,
  type QuestionRow,
  sha256Hex,
  topMappingErrors,
  truncate,
} from "./types";
