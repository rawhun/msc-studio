# Validation record

**Date:** December 20, 2026

**Scope:** MSC Studio hardened browser-local beta; compile-only workflow, local distribution, and static Vercel deployment.

## Automated engineering checks

```sh
npm run check
```

This combines `npm test`, `npm run validate:fixtures`, `npm run validate:generated`, and `npm run build`. The latest observed Node test snapshot is **75 passing tests**. Both Python validation commands require Python 3 and `jsonschema`; neither is needed to run Studio.

| Area | Automated coverage |
| --- | --- |
| Compiler and outputs | Input limits/enums/revisions, protected wording, direct conflicts, deterministic content, generated schema guards, context scope/lifecycle/hash checks, and incomplete drafts. |
| Workspace history | Revision/context changes, current/stale output guards, asynchronous commit races, dependent snapshot invalidation, and prompt integrity handling. |
| Storage | IndexedDB adapter transaction boundaries, queued snapshot capture, legacy migration/cleanup, competing generations, corruption retention, failed commits, explicit reset, and weaker localStorage fallback behavior. IndexedDB tests use an event-driven boundary fake. |
| Backup/restore domain | Versioned envelope and bounded JSON validation, references/scopes/hashes, history digests, rejection of malformed/unsafe input, and fresh-review reset after import. |
| Search | Project/scope/status filtering, lexical matching/ranking, deterministic ordering, and result limits. |
| Static server/build | Exact asset paths, methods/Host/path validation, security/cache headers, symlink escapes, port validation, isolated release files, reproducible manifest digests, and preserving the previous output on failed input validation. |
| Independent schema checks | Supplied valid/negative fixture cases, hash/reference consistency, and actual compiler intent/receipt outputs for four modes and incomplete drafts with Python Draft 2020-12 validation. |

Server tests exercise the actual request handler and filesystem streams with request/response test doubles. A loopback listen attempt in the shell was denied with `EPERM`, so those tests do not establish the HTTP transport/parser behavior. The build test checks that source-only files and user data are excluded. Manifest reproducibility means the same source bytes produce the same static manifest; it makes no claim about byte-identical ZIP containers.

## Observed manual browser checks

These checks were exercised in an earlier local browser session, separately from the automated suite:

| Workflow | Observation |
| --- | --- |
| Create, edit, review, compile | A task could be created and edited, protected wording reviewed, and a final brief compiled. |
| Original wording | The compiled contract preserved original Unicode task text verbatim. |
| JSON copy | Copied JSON was retrieved and parsed successfully. |
| JSON download | The downloaded JSON file was read back and inspected. |
| Reload | Saved task/workspace state persisted through a reload. |
| History | Saved compilation snapshots could be inspected. |
| Context revocation | Revoking a note invalidated dependent prompt snapshots, preventing their reuse. |
| Project boundary | Context from one project was isolated from another project's task workflow. |
| Incomplete preview | An incomplete draft could be previewed with its incomplete status visible. |
| Narrow layout | At a 320 px viewport, document `scrollWidth` and `clientWidth` were both 320 px in the exercised state. |

The IndexedDB, backup/restore, lexical search, and release-server hardening were added after that baseline session. Their current UI paths need manual regression confirmation, including the restore count preview, cancellation, current-backup action, explicit replacement, and fresh-review behavior. Automated domain tests do not demonstrate those browser interactions. Competing real browser tabs, migration/recovery, keyboard/assistive technology, and supported-browser coverage remain release checks.

The production alias `https://msc-studio-pi.vercel.app` returned HTTP 200 and the expected app HTML in the release smoke check; the Vercel deployment was reported ready. This confirms the static response is available, not the full interactive UI. The current IndexedDB, backup/restore, and recovery UI still need the manual regression checks listed above.

## Evidence limits

The app compiles prompts and contracts. It does not call a provider, execute the requested task, or independently verify the outcome. Usage remains unavailable where it was not measured. The checks above and the supplied synthetic AARE experiment do not establish model savings, higher accuracy, full M1–M5 acceptance, or whole-production readiness. See [the release guide](Release.md) for operation and remaining gates.
