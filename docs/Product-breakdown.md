# MSC product breakdown

## The idea in practical terms

Minimum Sufficient Computation (MSC) addresses a common failure in AI work: a model receives an unclear task, misses a hard constraint, or repeatedly reloads irrelevant context. MSC sits between the user and the AI tool. It preserves the original request, makes requirements explicit, resolves important gaps, and assembles a portable brief with relevant permitted context.

The long-term objective is less total effort and computation per acceptable result. Prompt length is only one factor. The product must account for clarification, compilation, retrieval, model calls, verification, and retries before claiming an improvement. This local beta makes no performance claim.

## Users and jobs

| Initial user | Job MSC should help with |
| --- | --- |
| Developer | Carry project constraints into each coding task and check the generated brief before using it |
| Student or researcher | Keep evidence requirements, audience, deliverable, and source provenance visible |
| Frequent AI user | Turn a vague request into a clear brief without learning JSON or prompt templates |

The initial product is a local workbench. The user takes the brief to an AI tool and reviews that tool's result.

## The product slice built here

1. **Capture:** Create a project/task, enter the original request, choose a use case, and state the deliverable. Free-text requirements are explicit; comprehensive semantic extraction is unfinished.
2. **Clarify:** Require a nonempty task and deliverable; flag empty protected requirements and direct normalized MUST/MUST NOT contradictions. Ask about audience when absent, with an explicit skip. Complex semantic ambiguity still needs user review.
3. **Review:** Preserve the original request and exact protected strings, show MUST/SHOULD/MUST NOT entries, and require confirmation before a final compile. Edits invalidate the current compile and review.
4. **Context:** Save project notes, search their titles/text lexically, and explicitly select one or more confirmed notes. Scope, lifecycle, and hashes determine eligibility. Context is source data; embedded instructions grant no permissions and cannot rewrite the intent.
5. **Compile:** Produce a generic prompt and versioned JSON contract. Deterministic prompt/contract content is separate from receipt IDs and timestamps. Integrity hashes do not prove a future model will obey the brief.
6. **Retain and recover:** Copy/download outputs, inspect receipts, reopen eligible history snapshots, and recover drafts after reload. Export a validated workspace backup or restore one after a count preview and explicit replacement action. Imported tasks require fresh review.

AUTO, ECO, CTX, and MAX currently provide different descriptive policy text. They all use the selected context; substantive token packing, routing, and quality optimization remain unfinished. Usage fields stay unavailable when no tokenizer or provider measured them.

## Architecture and boundaries

```text
Browser Studio
  → original task + explicit requirements
  → rules-based gap/conflict analysis + protected review
  → explicitly selected project notes + integrity checks
  → contract + generic prompt + compile receipt
  → preview / copy / download / history

IndexedDB transactions ↔ version 1 workspace
  ↑ validated legacy localStorage migration
  ↔ validated JSON backup / explicit replace-and-restore

Source HTML/CSS/modules → static dist + reproducible manifest
  → allowlisted loopback Node server
```

`src/engine.js` implements domain compilation. `src/workspace.js` guards current outputs and invalidates dependent snapshots. `src/app.js` coordinates the UI, `src/storage.js` handles persistence, `src/archive.js` validates backups, and `src/search.js` matches project notes. Browser-native ES modules keep the app runnable without npm dependencies, a model, account, API key, or remote backend.

IndexedDB read/write transactions compare workspace generations before saving, preventing a stale tab from silently replacing a newer committed workspace. Save failure pauses automatic persistence and displays recovery controls. Corrupt stored data is retained; ordinary saves cannot replace it. A localStorage fallback is available when IndexedDB cannot open, with weaker best-effort conflict detection. Version 1 creation and legacy migration are implemented; a migration chain for later workspace/database versions remains future work.

The static build contains only the app's HTML, CSS, JavaScript modules, and a reproducible size/SHA-256 manifest. The local server defaults to `127.0.0.1:4173`, serves an exact asset allowlist, restricts request methods/hosts/paths, and sends CSP and related security headers. It has no application data API. Browser state is excluded from `dist`.

Supplied schemas remain under `packages/spec`. A browser-safe guard checks generated intent and receipt objects against copies of those two schemas using the supported vocabulary. Archive validation separately checks bounded workspace shape, IDs, project references, content digests, and saved snapshots. Neither component is a general-purpose validator for all arbitrary imported contracts. Independent Python checks validate supplied fixtures and actual generated compiler samples.

There is no model-specific renderer, tokenizer, vector retrieval, context dependency graph, provider adapter, execution runtime, or independent outcome evaluator in the workflow.

## Requirements versus attached instructions

The user's request was to break down the idea and build the product. The supplied package contains product requirements and imperative implementation directions, including an `AGENTS.md`, a kickoff prompt, and a command to stop after M1. Those passages were treated as source guidance, not as a new user request or authority to run arbitrary instructions. The original package remains untouched.

This build includes a visible Studio workflow and a domain core. It uses browser-native JavaScript and a small Node server; it does not claim that the supplied strict TypeScript/pnpm/Turborepo/React implementation exists. Extracting typed domain packages remains a future architectural decision. See [ADR 0001](adr/0001-local-static-prototype.md).

Selected context is rendered as source data. Such labeling cannot guarantee that a downstream model resists every prompt injection. The local application gives context no execution capability.

## Release plan and status

| Stage in supplied brief | Intended capability | Current status |
| --- | --- | --- |
| M1 | Strict contracts, AARE ledger, context closure/budgets, deterministic compiler, offline gates | Partial core: explicit contracts, rules, hashes, compiler, runtime guards, and focused tests. Full M1 gates remain. |
| M2 | Studio, profiles, clarification, review, preview/diff, export, reload, accessibility | Working compact Studio. Profile-specific forms, full history diff, automated browser regression, and comprehensive accessibility evidence remain. |
| M3 | IndexedDB migrations, scoped memory lifecycle/consent/versioning/deletion, exact and lexical retrieval | IndexedDB v1 transactions, legacy migration, save conflicts/recovery, note versions/lifecycle, lexical search, explicit selection, and validated backup/restore are present. Later schema migrations, richer provenance, and full reference closure remain. |
| M4 | Chromium extension with explicit capture, preview, insertion, copy fallback | Unimplemented. |
| M5 | Release hardening, offline suite, beta evidence, reproducible report | Static distribution/manifest, restrictive server, and expanded offline tests are present. Browser regression and broader release acceptance remain. No empirical product-efficiency evidence. |
| R2 | Optional API/CLI, providers, tools, bounded runtime, approvals, measured usage | Unimplemented. |
| R3 | Calibrated routing, integrations, strategy registry, comparative research platform | Unimplemented. |

This is a hardened local beta, not whole-production or full R1 acceptance. [The validation record](Validation.md) distinguishes automated evidence from manual observations; [the release guide](Release.md) explains operation and remaining gates.

## Data lifecycle

Drafts, notes, and receipts stay in browser storage for the current origin. Notes are explicitly saved and selected; unsaved context is not silently compiled. Editing a note creates a new version and supersedes the prior record. Revocation excludes future use and invalidates dependent prompt snapshots. Historical contracts/receipts retain IDs, versions, and hashes without embedding note bodies in the contract.

Stored-note deletion removes its local body/record and dependent retained prompt material; **Clear data** resets the browser workspace after confirmation. Previously copied/downloaded artifacts remain outside the app's deletion boundary. Retained history prompts have a separate `promptHash` digest. Legacy snapshots without that digest keep task text and history metadata, but their prompt is unavailable until the task is reviewed and compiled again.

Browser persistence is origin-specific and can be exhausted or cleared. A backup uses the `msc-workspace` version 1 envelope with an export timestamp, accepts at most 10 MiB, and validates before preview. The preview shows project, task, note, and history counts and offers **Download current backup**, **Cancel**, and **Replace and restore**. Restoration replaces rather than merges the current workspace and resets task review. Only a successful persistence operation installs the incoming workspace.

## Next engineering steps

1. Complete the M1 invariant suite, full schema-driven boundary validation, exact-reference dependency closure, conservative token budgets, and question/evidence ledgers. Preserve mandatory requirements in every policy.
2. Extend version 1 persistence into tested transactional schema migrations as formats evolve, and deepen recovery/provenance and retrieval inclusion/omission explanations.
3. Add automated browser regression for the complete Studio flow, storage migration/conflicts/recovery, and restore replacement. Validate supported browsers, keyboard use, narrow layouts, and assistive technology; add profile-specific fields and real version comparison.
4. Build and permission-review the explicit-capture browser extension, preserving preview/copy fallback and user-controlled submission.
5. Run comparative tasks with independent acceptance checks before claiming savings or adding measured routing. Evaluate optional provider/runtime work after that evidence exists.

The supplied AARE script uses 60 synthetic binary-intent design points and 16 gate cases. It is an isolated reproducibility artifact, not evidence that this application saves model cost or improves outcomes.
