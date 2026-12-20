# @qualifly/platform

Adapters for everything vendor-specific (Spec 00 §5.6). Each has a real implementation and a fake for tests.

| Export | Real | Fake |
|---|---|---|
| `Logger` | `createLogger()`: one JSON line per event, `.child(ctx)` | `createLogger({ write: () => {} })` |
| `Settings` | `createDbSettings(db, { ttlMs })`: Workers 60 s cache, jobs `Infinity` | `createFakeSettings(overrides)` |
| `loadEnv(schema, source)`, `EnvParts` | Validates env at startup; `CONFIG_INVALID` lists every bad variable | n/a |
| `Crypto` | `createCrypto({ current, previous })`: AES-256-GCM, tokens `v{n}.base64url(iv‖ct‖tag)` | Use a fixed test key |
| `BlobStore` | `createR2BindingBlobStore(bucket)` (Workers), `createS3BlobStore(...)` (jobs) | `createFakeBlobStore()` |
| `LlmClient` | `createGuardedLlmClient({ transport: createAnthropicTransport(key), usage: createDbUsageStore(db), settings })` | `createFakeLlmClient(responses, { settings })` |

**LLM budget guard:** every call checks `llm.paused` and month-to-date spend against `llm.monthly_cap_usd`, records a row in `llm_usage` (success or failure), validates JSON with the given Zod schema, and retries invalid JSON once. A model without a price in `DEFAULT_PRICES` is refused at startup. Defaults: small `claude-haiku-5-5`, large `claude-sonnet-5-5`.

**Prompt caching (Spec 02 §5.2):** `cacheSystem: true` sends the system prompt as one text block with `cache_control: { type: "ephemeral" }` (5-minute cache; it must exceed the model's minimum cacheable size, 512 tokens for Haiku and Sonnet 5.5). Cache-write and cache-read tokens come from the API's `usage` and are stored in `llm_usage.cache_write_tokens` / `cache_read_tokens`. `costUsd(price, { input, output, cacheWrite, cacheRead })` prices each kind; the long-context price applies when the whole prompt (input + cache write + cache read) exceeds the model's threshold. `temperature` is passed through when set. `completeJsonWithMeta` returns `{ value, model }` with the model id that answered. An `LLM_FAILED` raised by the transport carries `details: { transport: true, status }`; `isTransportFailure(err)` and `isProviderAccountError(err)` (401/403, or a credit/billing message) let callers stop a run instead of blaming an item. Default monthly cap: $8 (D36).
