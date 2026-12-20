# MSC Studio release guide

**Release scope:** Hardened MSC Studio beta, December 20, 2026. Compile-only; no provider, autonomous execution, or cloud sync is included. The static production deployment is live at [https://msc-studio-pi.vercel.app](https://msc-studio-pi.vercel.app).

## Build and run

Use Node.js 22.17.1 or a compatible modern Node runtime. There are no npm dependencies to install.

```sh
npm run check
npm start
```

`check` runs Node tests, both Python validators, and the static build. Python 3 with `jsonschema` is required for those validators. To build and run the app without running validation tooling:

```sh
npm run build
npm start
```

Open **http://127.0.0.1:4173** and leave the process running. `PORT=4174 npm start` chooses another port. `HOST` defaults to `127.0.0.1`. The source development command is `npm run dev`; source edits need another build before distribution serving.

`dist/` contains only HTML, CSS, eight JavaScript modules, and `manifest.json`. The manifest records sorted asset paths, byte lengths, and SHA-256 file digests. Workspace data, source documentation, fixtures, tests, and Python tools are excluded. The server exposes only the app asset allowlist, so the manifest is available on disk for release inspection. No packaging command publishes the app.

## Production deployment and updates

`vercel.json` configures `npm run build` and `dist/` as the static output directory, with the same five security header values as the local server: Content Security Policy, Referrer Policy, `X-Content-Type-Options`, `X-Frame-Options`, and Permissions Policy. The current production URL is [https://msc-studio-pi.vercel.app](https://msc-studio-pi.vercel.app).

From the project root, run the project checks and publish a new production build with the Vercel CLI:

```sh
npm run check
vercel --prod
```

The CLI uses the project link saved for this directory and publishes to the production domain configured for `msc-studio`. Keep local `.vercel` and `.env.local` files out of source control; `.gitignore` already excludes them. Review the URL and ready status returned by Vercel after each deployment.

Browser storage is origin-scoped. A Vercel site has a different origin from `http://127.0.0.1:4173`, so an existing local workspace will not transfer automatically. Before changing origins, use **Settings → Export workspace** locally, open the deployed site, and use **Settings → Choose backup** followed by the count preview and **Replace and restore**.

## Back up and restore

Use **Settings → Export workspace** to download the current projects, tasks, notes, and history in an `msc-workspace` version 1 JSON envelope. Keep backups in a location you control. They can contain original task text, saved note bodies, and retained prompts.

Use **Settings → Choose backup** to validate a JSON backup of at most 10 MiB. The preview shows project, task, note, and history counts. **Download current backup** preserves the current workspace first; **Cancel** closes the preview; **Replace and restore** commits the incoming workspace. Restore replaces the workspace instead of merging it and requires protected-text review again before final compilation.

The workspace belongs to the browser origin. Changing browser, browser profile, hostname, or port opens separate storage. Use backup/restore to transfer a workspace intentionally.

## Storage recovery and reset

IndexedDB is preferred and legacy localStorage migrates after a successful validated commit. An unchanged legacy copy is removed only after that commit; failed migration keeps it. The localStorage fallback reports its weaker storage mode in Settings.

If the storage banner reports a competing tab or failed save, automatic saving is paused. **Export current edits** preserves the in-memory workspace; **Reload saved workspace** reloads the stored version. Corrupt stored data is retained rather than silently overwritten. Exporting current edits does not export unreadable raw storage bytes.

**Settings → Clear data** resets this app's workspace after confirmation. Export important work before using it. **Delete stored note** removes one note and dependent retained prompt material; revocation retains the note body while excluding future use. Neither action removes previously copied/downloaded artifacts.

## Remaining release gates

The current engineering suite and build checks are documented in [Validation](Validation.md). Before broader distribution, complete browser regression for the latest IndexedDB/search/restore UI, real competing-tab recovery, supported browsers, keyboard/assistive technology, and storage quotas/failures. Add transactional migrations when advancing beyond schema version 1.

Complete M1/R1 contract closure, token budgets/tokenization, richer provenance, profile-specific forms, history diff, extension capture, and independent outcome evaluation remain product work. Passing local checks does not establish measured model savings, full R1 acceptance, or whole-production readiness.
