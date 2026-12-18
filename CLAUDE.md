# Qualifly: instructions for Claude

Qualifly tells job seekers which application question will reject them before they apply, and explains rejections afterwards. Start with `README.md` and `docs/MVP_PLAN.md`.

## Workflow: spec first, no code before an approved spec

1. Every module gets a spec file in `docs/specs/` before any code is written for it.
2. Each spec is settled in a **grill-me session** with Osama (`/grill-me`, project skill in `.claude/skills/`). Ask in rounds, give a recommended answer for every question, and look facts up yourself instead of asking for them.
3. Write the spec only after Osama confirms the session reached a shared understanding. Mark it **Approved** in `docs/specs/README.md`, push it on a branch and open a pull request. `main` is protected: every change, specs included, goes through a pull request that Osama merges.
4. **Spec 00 (Foundation) is built and verified first**, then the remaining specs are grilled. After that, no implementation code for a module until its spec is Approved, and the parallel waves start only once all their specs are Approved (decision D29). Exception: Spec 01 is built ahead of Specs 02 and 03 (D32).
5. Implementation is done by sub-agents working in parallel, one per spec. Each spec must give a sub-agent everything it needs on its own: scope, interfaces it owns, interfaces it consumes, data it reads and writes, acceptance criteria and tests.

## Rules that apply to every module

- Never help a user change a truthful answer. Never auto-apply.
- Every inference is labeled "likely" and shows its evidence. "Unknown" beats a wrong verdict.
- Official public APIs only (see `docs/DATA_SOURCES.md`). No scraping of sites whose terms forbid it.
- The LLM structures text; deterministic code makes decisions.
- Never commit secrets. `.env` files are ignored; add new variables to `.env.example`.
- Record any decision that changes the plan as a new row in `docs/DECISIONS.md`.

## Commits

End commit messages with the attribution lines the session provides.
