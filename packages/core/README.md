# @qualifly/core

Shared contracts as Zod schemas (Spec 00 §5). Every package imports these; nothing redefines them.

| Export | What it is |
|---|---|
| `ATS`, `KnockoutType` (`KNOCKOUT_TAXONOMY_VERSION = "v1"`), `ItTrack`, `CORE_IT_TRACKS`, `Region`, `CountryCode`, `LanguageCode`, `CefrLevel` | Enums and codes |
| `Condition` | Discriminated union, one shape per knockout type, each with `source`, `sourceText`, `confidence` |
| `QuestionVerdict`, `PostingSummary`, `summarizePosting()` | Verdicts and the posting summary rule (any knockout → likely_knockout; all pass → pass; else unknown, including zero verdicts) |
| `Posting` | Shared read model of a posting |
| `AppError`, `ErrorCode`, `ApiErrorBody`, `isAppError()` | Errors and the API error body |
| `newId()`, `newShortId()`, `slugify()` | UUIDv7 ids, 8-character public ids, URL slugs |

`ErrorCode` is append-only.
