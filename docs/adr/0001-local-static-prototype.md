# ADR 0001: Browser-native Studio and local static distribution

**Status:** Accepted for the hardened local beta

**Date:** 19 December 2026

## Context

The supplied brief describes a broad staged product and prescribes a strict TypeScript monorepo with pnpm/Turborepo, React/Vite, IndexedDB, and multiple packages. Its embedded agent instructions say to deliver M1 before Studio. The user's direct request is to break down the idea and build the product; the subsequent request is to move toward production. The workspace began empty.

A usable local Studio is the concrete deliverable. The implementation started with a small browser-native slice and has been hardened with transactional persistence, validated backups, scoped search, integrity guards, and a distributable static build. This scope remains smaller than the source brief's complete R1 release.

## Decision

Use browser-native JavaScript ES modules, HTML/CSS, and a loopback Node static server. Node.js 22.17.1 is the observed development runtime; there are no npm runtime or build dependencies. Keep domain compilation in `src/engine.js`, current-output guards in `src/workspace.js`, and browser coordination in `src/app.js`. Use Web Crypto SHA-256 for content integrity metadata, including retained prompt digests.

Use `src/storage.js` to prefer IndexedDB version 1 with transactional generation comparisons for competing saves. Validate legacy localStorage data and remove its unchanged legacy copy only after a successful IndexedDB commit. Retain corrupt stored data and stop automatic persistence on validation or save failures. Fall back to localStorage only if IndexedDB cannot open; disclose its weaker conflict guarantees. A later schema migration chain is separate work.

Use `src/archive.js` for bounded JSON backup/restore validation and `src/search.js` for scoped lexical note search. Restoration requires a validated count preview and explicit workspace replacement, and resets protected review on imported tasks. Context inclusion stays explicit even when search finds several eligible notes.

Keep supplied version 0.1.0 schemas and fixtures under `packages/spec`, separate from app state. Bundle copies of the intent and receipt schemas for generated-output checks through a vocabulary-limited browser guard, and test those copies against the source schemas. Keep the original Downloads package unchanged. Use Node's built-in tests and separate Python/jsonschema fixture/generated-output validation.

Build `dist/` from an exact HTML/CSS/module allowlist, with a sorted size/SHA-256 manifest and no workspace data, docs, fixtures, or tests. The Node server defaults to `127.0.0.1:4173`, serves only those assets, and sends a restrictive CSP and related browser headers. `npm start` serves `dist`; `npm run dev` serves source.

Compilation stays local and produces a generic prompt, JSON contract, and receipt. It grants no provider/runtime execution capability and makes no model call.

## Consequences and limits

- The capture → clarify → review → compile → export workflow is usable with local persistence and recovery. The source brief's full M1–M5 gates and prescribed monorepo are unfinished.
- IndexedDB provides atomic version 1 workspace saves; transactional migrations beyond version 1 need implementation and testing. The localStorage fallback has an unavoidable simultaneous-write race. Browser storage is origin-specific and is not a durable backup.
- Backup validation checks supported bounded workspace shapes and their references/digests. The browser schema guard covers the vocabulary used by the two bundled generated-output schemas; complete schema-driven enforcement at every boundary remains future work.
- JavaScript has less static checking than the proposed TypeScript stack. Typed package extraction remains an architectural follow-up if extension or integration reuse warrants it.
- The modes change descriptive policy text. Model routing, measured efficiency, token estimation, and substantive context packing are unfinished.
- Digests support local integrity checks. They do not establish semantic adherence or successful execution by a future model.
- A reproducible static distribution and passing engineering checks do not constitute a browser regression suite, comprehensive accessibility/security audit, public deployment, or whole-production acceptance.

## Revisit when

The next iteration needs format changes, extension reuse, typed domain packages, richer contract enforcement, or provider/runtime integrations. Preserve validated local behavior and add explicit migration/regression evidence before expanding those boundaries.
