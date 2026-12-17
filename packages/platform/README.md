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
