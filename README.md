# MSC Studio

MSC Studio is a hardened local beta for turning a task into a reviewable intent contract and a portable prompt. Enter a goal, make its requirements explicit, select saved project context, then review and export the brief. The original request stays intact. Compilation does not run the task or contact a model.

[The product breakdown](docs/Product-breakdown.md) explains the idea, implemented scope, and remaining work. This build deliberately uses browser-native JavaScript; it does not claim the supplied brief's full TypeScript monorepo or complete R1 release. The original developer package is untouched.

## Run locally

Use Node.js and a modern browser. The observed development runtime is Node.js **22.17.1**. There are no npm dependencies to install, account to create, or provider key to configure.

Build the distributable and serve it:

```sh
npm run build
npm start
```

Open **http://127.0.0.1:4173**. The server defaults to the loopback address `127.0.0.1` and port `4173`. If the port is occupied, use `PORT=4174 npm start` and open the address it prints. Keep the server running while using the app. A different port has a separate browser workspace.

For source development, run `npm run dev`. Rebuild after changing source before using `npm start`. Use the server address instead of opening `index.html` directly: ES modules and Web Crypto depend on the browser's local-origin support. Assets load locally and the app needs no remote service.

The build copies only the app's HTML, CSS, and JavaScript modules into `dist/`, plus a reproducible file-size/SHA-256 manifest. It excludes workspace data, docs, fixtures, and tests. The local server and Vercel deployment use the same restrictive Content Security Policy and related browser security headers. The production site is live at [msc-studio-pi.vercel.app](https://msc-studio-pi.vercel.app). Each origin stores its own browser workspace, so use Export/Restore to move work between localhost and the hosted site. See [the release guide](docs/Release.md) for backup, reset, and deployment steps.

## Try the workflow

1. Open the initial project or use the project add button to create one; select **New task**.
2. Describe the task and specify the expected deliverable. Audience is optional and can be explicitly skipped.
3. Add MUST, SHOULD, and MUST NOT requirements. Review the original request and mandatory requirements, and resolve any reported blockers.
4. Optionally paste context and select **Save and include context**, or search saved project notes. Explicitly include one or more confirmed notes. Unsaved context is not included.
5. Confirm the protected-text review and compile. Switch between prompt, JSON, and receipt previews, then copy or download the result.
6. Reload to recover the workspace, inspect saved compilations in History, and use Settings to export a backup or restore one after reviewing its counts.

## What is implemented

- Local projects, task drafts, revisions, protected requirements, and a review gate.
- Deterministic checks for required fields and direct normalized MUST/MUST NOT conflicts. Arbitrary semantic contradictions still need user review.
- Project-scoped lexical note search, explicit multiple-note selection, lifecycle controls, and content hashes. Source material remains data and grants no application permissions.
- Generic prompts, versioned JSON contracts, and compile receipts that distinguish unavailable usage from measured values.
- Runtime input, scope, reference, and integrity checks, plus a browser-safe guard for generated intent and receipt shapes. The guard supports the bundled schema vocabulary; it is not a general JSON Schema validator.
- AUTO, ECO, CTX, and MAX policy choices. They change descriptive compilation policy; context packing, model routing, and token budgets remain unfinished.
- Transactional IndexedDB persistence, legacy localStorage migration, competing-tab save checks, visible save-error recovery, and a best-effort localStorage fallback.
- Validated workspace backup/restore with a 10 MiB limit, a count preview, an explicit replacement action, and a fresh review requirement after import.
- History prompt digests and invalidation when a dependent note changes, is superseded, or is revoked.

## Data and limitations

Drafts, notes, and receipts stay in browser storage for the current origin. IndexedDB is preferred. Existing localStorage data migrates only after validation and a successful IndexedDB commit; the legacy copy is retained if that commit fails. When IndexedDB cannot open, the localStorage fallback detects observed competing changes but cannot provide a transactional cross-tab guarantee.

A competing-tab conflict or storage failure stops automatic saving and shows export/reload controls. Stored data is retained when validation fails. The editor can contain unsaved edits, so export those edits before reloading. Browser storage can be cleared or exhausted; use **Settings → Export workspace** for important work. **Choose backup** validates a backup and shows project/task/note/history counts. **Replace and restore** replaces the current workspace; **Download current backup** is available in that preview. Imported tasks require protected-text review again.

Revoke excludes a note from future use and invalidates dependent prompt snapshots. History can retain contract/receipt IDs, revisions, and hashes. **Delete stored note** removes its local body/record and dependent retained prompts; **Settings → Clear data** resets the entire local workspace after confirmation. Copied and downloaded artifacts remain wherever you saved them. Legacy history prompts without a prompt digest are unavailable; task text and history metadata are retained so the task can be reviewed and compiled again.

This beta does not establish full M1–M5 acceptance. Complete schema-driven boundary validation, transactional schema migrations beyond version 1, exact-reference dependency closure, richer provenance, context budgets/tokenization, profile-specific forms, full history diff, a browser extension, automated browser regression, and independent outcome evaluation remain. Providers, tools, autonomous execution, accounts, and cloud sync are later product phases. No model savings, accuracy improvement, or research outcome is claimed.

## Verify

Run the combined engineering check:

```sh
npm run check
```

Its individual commands are:

```sh
npm test
npm run validate:fixtures
npm run validate:generated
npm run build
```

Node's built-in test runner covers compiler/workspace guards, storage, archive validation, lexical search, static serving, and build isolation. Both Python checks require Python 3 and the `jsonschema` module; that dependency is not required to run Studio. The fixture checker validates supplied schemas/examples and negative cases. The generated-output check invokes the actual compiler and independently checks intent/receipt samples using Python's Draft 2020-12 validator. These checks establish local behavior, not downstream model outcomes or performance. [The validation record](docs/Validation.md) separates automated checks from observed browser behavior and remaining manual checks.

## Production deployment

The Vercel project `msc-studio` serves the static build produced by `npm run build` from `dist/`. Its production URL is [https://msc-studio-pi.vercel.app](https://msc-studio-pi.vercel.app). The app does not sync workspace data to Vercel: browser data stays local to the current origin. Transfer an existing localhost workspace with Export/Restore before continuing on the hosted site.

## Source layout

| Path | Responsibility |
| --- | --- |
| `index.html`, `styles.css` | Studio interface and responsive styles |
| `src/app.js` | Project/task UI, context actions, persistence coordination, copy/download |
| `src/engine.js` | Intent analysis, contract assembly, hashing, prompt/receipt compilation |
| `src/workspace.js` | Current-output guards and dependent snapshot invalidation/purge |
| `src/storage.js` | IndexedDB transactions, legacy migration, competing-tab checks, fallback |
| `src/archive.js` | Bounded backup envelope, workspace validation, restore review reset |
| `src/search.js` | Project-scoped lexical note matching and reasons |
| `src/validate-wire.js`, `src/wire-schemas.js` | Generated-output guard and bundled intent/receipt schemas |
| `scripts/serve.mjs` | Allowlisted local development/distribution server |
| `scripts/build.mjs` | Isolated static distribution and reproducible manifest |
| `packages/spec/` | Supplied schemas and synthetic fixture data |
| `tests/` | Node engineering checks |
| `scripts/verify_generated.py` | Independent schema validation of actual compiler outputs |
| `research/aare_synthetic/` | Supplied synthetic benchmark, separate from product evidence |
| `docs/adr/` | Implementation decisions and tradeoffs |
