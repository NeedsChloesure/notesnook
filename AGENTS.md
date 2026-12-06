# AGENTS.md

Guidance for agents working in **this repository**, which is a personal fork of
[streetwriters/notesnook](https://github.com/streetwriters/notesnook).

Read this before changing anything: it lists every way this tree differs from
upstream, so you do not accidentally undo a local change or lose an upstream
fix. `README.md` has a short user-facing summary of the same fork; this file is
the detailed, merge-oriented version.

## The fork in one minute

|                     |                                                                                  |
| ------------------- | -------------------------------------------------------------------------------- |
| `my-origin`         | `git@github.com:NeedsChloesure/notesnook-personal.git` — the fork                |
| `nn-origin`         | `https://github.com/streetwriters/notesnook.git` — upstream                      |
| version             | `apps/web/package.json` → `3.4.13+chloe.2` (upstream version + `+chloe.N`)       |
| fork commits        | `git log --oneline --author=needschloesure`                                      |
| only care about web | mobile/desktop are not maintained here; do not fix them "while you are in there" |

Versioning: the `chloe.N` counter is bumped by hand for local-only changes, and
reset to `+chloe.1` by the sync automation when upstream's version increases.

### Upstream sync is automated, and it always picks the fork

`.forgejo/workflows/sync-upstream.yml` runs weekly (and on demand) — CI runs on
Forgejo now, see section 11. It compares
the upstream version with the fork's, merges `upstream/master` into a
`sync/upstream-<version>` branch with `-X ours`, resolves any remaining
conflicts **in favour of this fork** (including modify/delete conflicts, where
it keeps the fork's deletion), bumps the version, pushes, and opens a PR.

Two consequences you must design around:

1. **An upstream edit to a file this fork has modified is silently outvoted.**
   The only place it shows up is the sync PR diff, so when reviewing a sync PR
   look specifically for upstream changes to fork-touched files (listed below).
2. **Every local edit is a permanent merge cost.** Keep changes small and
   self-contained, prefer new files over edits to upstream files, and never
   reformat or rename upstream code wholesale.

Manual syncs (as done for 3.4.12 and 3.4.13) merge `nn-origin/master` straight
into `master` instead of going through a sync branch/PR: same conflict policy
(fork wins, then re-check upstream's edits to fork-touched files), then run
`scripts/prune-removed-paths.mjs`, bump the version, and rebuild `packages/intl`
so the `.po` files pick up new strings with correct line refs.

## What is different from upstream

### 1. Search (`e43fd981b Search improvements`, `9d7b12135` completeness follow-up) — the largest divergence

Three layers changed:

**Ranking** — `packages/core/src/utils/search-ranking.ts` (new) maps hits from
three sources that do not share a scale (title FTS bm25, content FTS bm25 with
different weights, and a `REGEXP` fallback for tokens too short for the trigram
index) onto one positive score where larger always means more relevant. Title
hits outrank body hits; real full-text hits outrank regex-only hits. Tests:
`packages/core/src/utils/__tests__/search-ranking.test.ts`,
`packages/core/__tests__/lookup-ranking.test.js`.

**Query pipeline** — `packages/core/src/api/lookup.ts` was refactored so the two
note entry points cannot disagree:

- `notes()` and `notesWithHighlighting()` both go through `collectNoteMatches()`
  and `applyQueryFilters()`; the latter is the only place `field:value` filters
  become SQL and is shared by every call site.
- `filtersOn(query, field)` reports whether a query carries a filter.
- `searchScope(query, scope, includingArchived?)` implements the scope policy:
  a scope runs _before_ the query, so a view that hides (or forces) archived
  notes would overrule `archived:true`; pass the view's scope plus the same
  scope with archived notes left in and the query decides. The third argument is
  optional — notebook/tag/color scopes say nothing about archivedness and need
  no sibling.
- `defaultScope(query)` is the scope used when a caller passes none; it widens
  the same way.
- `notesWithHighlighting`'s scope argument is now optional.
- `isQueryless` means "the query holds no text", not "nothing matched".

`packages/core/src/utils/query-transformer.ts` gained `serializeFieldValue`:
filter _values_ (`tag:ab`, `pinned:false`, dates) are literal and are no longer
run through the FTS rule that drops tokens under three characters.

`packages/core/src/collections/notes.ts` gained two search-scope siblings that
exist only to feed `searchScope`: `includingArchived` (not trashed, archived or
not) and `favoritesIncludingArchived`. `all`, `favorites` and `archived` keep
their upstream meaning — do not change them.

**Web UI** — `apps/web/src/utils/search-filters.ts` (token add/remove/clear,
validated by `apps/web/__tests__/search-filters.test.ts`),
`apps/web/src/components/search-filters-menu/index.tsx` (Tags/Colors submenus +
boolean toggles + Clear, writing real query tokens; Colors entries show a
swatch in the color's own hex code, via `valueFilter`'s optional `previews`
map — `a9680a5fc`),
`apps/web/src/components/route-container/index.tsx` (the filter button, shown
only on note-searching routes), and `apps/web/src/stores/note-store.ts`
(`searchScopeForContext`) wired into `views/all-notes.tsx` and `views/notes.tsx`.

Behaviour worth preserving:

- `archived:true` / `archived:false` work from All Notes, Favorites, the Archive
  view, and notebook/tag/color views.
- Nullable booleans go through core's `isFalse` helper (`IS NULL OR == 0`);
  a flag that was never toggled is `NULL`, not `false`.
- An unknown tag/colour matches **nothing** (it used to match every note), short
  filter values are kept, and a filter-only query such as `tag:work` returns the
  notes the filter selects.
- Filters only exist in note searches; Trash/Reminders/Tags/Notebooks searches
  ignore them, which is why the filter button is hidden there.

Known gaps: the mobile search screen was left alone (its scope is passed through
route params), and `pinned`/`conflicted` scopes have no archived sibling because
nothing searches through them.

### 2. Video attachment previews (`901a360a3`)

Video attachments open in a player dialog instead of downloading:
`apps/web/src/dialogs/video-preview-dialog.tsx` (new),
`apps/web/src/common/attachments.tsx`, `apps/web/src/components/attachment/index.tsx`,
`apps/web/src/components/editor/index.tsx`,
`packages/editor/src/toolbar/tools/attachment.tsx`.

### 3. Bundled web clipper (`7648b98b1`, `275a7c058`)

A customized clipper is built into the web app as `web-clipper.zip` and offered
under Settings → About. `scripts/build-web-clipper.mjs` (new) runs from the web
package's `prebuild` hook, so a deploy always carries a matching clipper;
`apps/web/.gitignore` excludes the generated zip. Also touched:
`extensions/web-clipper/build-utils/manifest.js`,
`extensions/web-clipper/src/common/constants.ts`,
`apps/web/src/dialogs/settings/other-settings.ts` (the download entry and
`installWebClipper` strings).

**Clipper UX rework (`58808c7a5`)** — the popup is now one-click save instead of
two-step (`Start clip` → preview → `Save clip`): the Save button clips, saves
via `saveClip`, notifies and closes in one handler
(`extensions/web-clipper/src/views/main.tsx`). The area/mode switchers stay
enabled while work is in flight; switching either bumps a request id that
invalidates the pending clip/save (in-progress work is discarded, not locked),
and cancels page-side selection if one is active. Node-selection mode is fixed:
it never worked because the content script returned `data: undefined`
immediately after entering selection mode, so the popup sat in "Clipped" with
no data. Now the content script starts the picker fire-and-forget and returns
`{ selecting: true }` (`extensions/web-clipper/src/content-scripts/all.ts`),
Done delivers the HTML through background storage, Cancel sends
`manual-cancel` (cleared in `extensions/web-clipper/src/background.ts`), and a
`cancel-selection` message lets the popup abort page-side selection.
`packages/clipper/src/index.ts` uses the passed `doc` instead of the global,
guards double entry (`isNodeSelectionActive`), snapshots selected nodes before
detaching listeners, tolerates a missing inlined `<head>`, and prefixes the
result with a doctype; new `cancelNodeSelection` export. Selection still needs
two popup opens (pick on the page, reopen to save) because the browser destroys
the popup on page click — a platform constraint, not a bug.

Clipper checks:

```bash
cd packages/clipper && npx tsc --noEmit -p tsconfig.json  # exit 0
cd extensions/web-clipper && npx tsc --noEmit -p tsconfig.json  # exit 0
MANIFEST_VERSION=3 node build-utils/build.js  # MV3 webpack build, exit 0
```

Note: building `@notesnook/clipper` regenerates the **tracked**
`apps/mobile/ios/extension.bundle/clipper.bundle.js`. Mobile is not maintained
here — revert that hunk (`git checkout --` it) so clipper work does not drag
mobile build output into the diff.

### 4. WebP profile pictures (`4606818a5`)

`wasm-webp` added to `apps/web/package.json`, wired through `apps/web/vite.config.ts`,
used by `apps/web/src/dialogs/edit-profile-picture-dialog.tsx`.

### 5. Editor callout patch (`c9dab2b98`)

`packages/editor/patches/prosemirror-commands+1.5.2.patch` stops callout blocks
merging into a neighbour when deleted, plus a regression test in
`packages/editor/src/extensions/callout/tests/join.test.ts`. Other patches in
`packages/editor/patches/` predate the fork.

### 6. Editor drag-and-drop attachments (`1faa8e6bd` part)

`apps/web/src/components/editor/index.tsx`: dropping files onto the editor
container (not just the drag overlay) attaches them via `attachDroppedFiles()`.
The overlay is now purely decorative (`pointerEvents: "none"`) so a flickering
overlay can no longer swallow the drop. Upstream handles drop on the overlay
only; do not "simplify" this back.

### 7. Core attachment-relation sync fix (`1ee7cac24`, merged via `38258fad0`)

`packages/core/src/database/sql-collection.ts`: relations to attachments can
sync when the related item does not yet exist locally because it was excluded
from the sync. Regression test in `packages/core/__tests__/attachments.test.ts`.

### 8. Deployment is Cloudflare, not upstream's workflows

`apps/web/wrangler.jsonc` deploys a Worker (`notesnook-app`) serving `./build`
as a SPA; `npm run deploy` in `apps/web` runs `npm run build` (which triggers the
clipper build) then `npx wrangler deploy`. Response headers live in
`apps/web/public/_headers` now that `functions/_middleware.ts` is gone.

`.forgejo/workflows/deploy-web.yml` deploys that Worker automatically on every
push to `master` that touches `apps/web/**` (plus `workflow_dispatch`). It needs
the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; with
them unset it logs a notice and skips rather than failing every push. Deploys
are serialized with `cancel-in-progress: false` so a second push waits instead
of killing a mid-upload run. `wrangler` is pinned to major 4 in the workflow —
nothing in `apps/web` pins it, so bump that pin deliberately. The workflow also
runs `scripts/install-platform-binaries.mjs`: the lockfiles only record the
linux-arm64 builds of optional native packages (they are generated on an aarch64
machine) and the runner executes jobs in a linux/amd64 container, so `npm ci`
leaves it without esbuild/rollup/swc binaries.

Removed on purpose — do not re-add when syncing upstream:
`apps/web/functions/_middleware.ts` and `functions/tsconfig.json`, the ios /
monograph / theme-builder / themes / vericrypt publish workflows, desktop tests,
web preview/publish, android e2e, `nscurl.test.yml` (all in `278c2fb13`,
`e4e2eeb23`, `24952838f`, `e7b910da8`), plus trims in `apps/web/src/index.html`
and `apps/web/src/utils/updater.ts`.

Keeping them deleted takes more than `-X ours`. Conflict resolution keeps a
_conflicting_ file deleted, but it cannot see a resurrection: a brand new file
upstream adds under a path deleted here (new `.husky/` hooks, a new android or
ios workflow) merges in with no conflict at all. `scripts/prune-removed-paths.mjs`
holds that list (directories and globs, so future additions are covered) and
drops any of it that came back; the sync workflow runs it after the merge. Run
it yourself after merging upstream by hand:

```bash
node scripts/prune-removed-paths.mjs --dry-run   # show what would go
node scripts/prune-removed-paths.mjs             # remove it
```

### 9. Updater tolerates a service worker behind Cloudflare Access (`ffe33f514`)

The live site (`notesnook.beautiful.computer`, plus the `workers.dev` hostname)
sits behind Cloudflare Access. With a missing/expired Access session,
`GET /service-worker.js` answers with a 302 to the Access login page, and
browsers reject service worker scripts behind redirects, so
`registration.update()` rejects. `checkForUpdate()` in
`apps/web/src/utils/updater.ts` now catches that per registration, logs it,
and still publishes `updateNotAvailable` — previously the rejection escaped
as an unhandled error and left the updater hanging on "checking".
`downloadUpdate()` already guarded its `update()` call the same way.

This is tolerance, not a cure: updates simply defer until the next check with
a valid Access session. The infra fix is a Cloudflare dashboard change (not in
this repo): a second self-hosted Access application for
`notesnook.beautiful.computer/service-worker.js` with a **Bypass → Everyone**
policy — Access matches the most-specific path first, so the site-wide app
still gates everything else. Optional: also bypass `/assets/*` so Workbox
precaching during a new worker's install doesn't 302 without a session.
Do not "fix" this by removing the try/catch.

### 10. Repo tooling and formatting

- `.husky/` and `.commitlintrc.js` were removed (`36231cb2e`); commits here do
  not need to satisfy commitlint.
- **Commits carry no attribution trailers.** No `Co-Authored-By:` lines and no
  "Generated with" / "Made with" footer, including on commits an AI agent wrote.
  Subject and body only, in the style of the existing history. This applies
  retroactively: `git commit --amend` any unpushed commit that has one.
- `scripts/execute.mjs` and the upstream-sync workflow are fork-specific
  (`2f0fd97e0`); so is `scripts/prune-removed-paths.mjs` (see section 8).
- `core.tests.yml` / `web.tests.yml` skip entirely unless the test-credential
  secrets are configured (`1faa8e6bd`); a skipped CI run with the
  "credentials are not configured" notice is expected, not a failure.
- `packages/intl/locale/*.po` were rewritten wholesale in `2f0fd97e0`,
  `7648b98b1` and `4606818a5` (tens of thousands of lines). They contain both
  reformatting and fork-only strings, and they are the single worst conflict
  hotspot on a sync; prefer taking upstream's file and re-applying the fork
  strings (`installWebClipper*`, `animatedProfilePictureHint`) over merging line
  by line.
- **`apps/web/tsconfig.tsbuildinfo` is tracked.** Any `tsc` run rewrites it; use
  `git checkout -- apps/web/tsconfig.tsbuildinfo` to drop the noise.

### 11. CI runs on Forgejo, not GitHub

This fork's remote is a Forgejo instance, so CI lives in `.forgejo/workflows/`
and mirrors the upstream workflows one-for-one: `core.tests.yml`,
`editor.tests.yml`, `web.tests.yml`, `sync-upstream.yml`. `deploy-web.yml` has
no upstream twin — it is fork-only, and deploys the web app (section 8). The
`.github/` copies are deliberately left untouched so upstream edits to them keep
merging cleanly;
**they never run.** The shared node setup is therefore duplicated as
`.forgejo/actions/setup-node-with-cache/action.yml` (workflows use
`./.forgejo/actions/...`). When upstream changes a workflow, port the change to
its `.forgejo/` twin — that is the copy that matters.

What had to change in the port:

- `runs-on: ubuntu-latest` everywhere (upstream used `ubuntu-22.04`; only the
  label registered on the runner is reliable).
- `pull_request` instead of `pull_request_target`, and no `ready_for_review`
  type (not a Forgejo pull_request type). Same-repo PRs get the secrets either
  way, which is all this fork needs.
- `upload-artifact` / `download-artifact` **v3**: Forgejo supports v3 or its own
  patched v4, not GitHub's v4.
- The sync workflow opens its PR with a `curl` call to the Forgejo API using
  the automatic `GITHUB_TOKEN` instead of `gh`, and commits as
  `forgejo-actions[bot]`.
- `web.tests.yml` hard-codes the shard count `5` rather than reading
  `strategy.job-total`; keep it in step with the matrix list.

Instance-side setup that is not in the repo: Actions enabled with a runner
carrying the `ubuntu-latest` label, instance cache enabled (otherwise drop
`cache: "npm"` from the local action), and the test secrets `USER_EMAIL`,
`USER_PASSWORD`, `USER_TOTP_SECRET`, `USER_HASHED_PASSWORD` (core) and `USER_KEY`
(web). Without those the test workflows log the "credentials are not
configured" notice and skip, exactly as on GitHub.

## Checks to run

Core (fast, always):

```bash
cd packages/core
npx tsc --noEmit -p tsconfig.json   # exit 0
npm run build                       # exit 0 — required before web sees new core APIs,
                                    # the web app consumes packages/core/dist
npx vitest run                      # 47 files, 761 passing, 1 todo
```

Other workspace packages the web app consumes as built `dist` (rebuild when
touched — an upstream sync usually does). Skip them and `apps/web`
typechecks against stale declarations, reporting errors that look like merge
damage but are not (e.g. missing `nextBackupOn` / `lastBackupOn`, or editor API
arity mismatches at `components/editor/tiptap.tsx`):

```bash
cd packages/intl
npm run build                       # exit 0 — regenerates dist and the .po line refs
cd ../editor
npm run build                       # exit 0
```

Web:

```bash
cd apps/web
npx vitest run __tests__/search-filters.test.ts   # 25 passing
npx tsc --noEmit -p tsconfig.json                 # exits 2 with 29 PRE-EXISTING errors
npx eslint <changed files>                        # see pre-existing errors below
npx prettier --check <changed files>
```

One former flake, now fixed — don't re-chase it:
`packages/core/src/api/sync/__tests__/collector.test.js` ("note modified while
being collected should stay unsynced") simulated edits with `Date.now() + 1`,
which reproduces the collected snapshot's timestamp when two edits land in the
same millisecond (the note chunk is snapshotted after the first edit), so the
collector's guard rightly treated the note as unchanged. It now bumps the
stored `dateModified` by 1 per edit (`2abfdc4d9`). The underlying limit is by
design: the sync guard compares millisecond timestamps, so a real same-ms edit
is undetectable without a version counter.

Known pre-existing failures — do not chase, do not "fix" by loosening a check:

- `apps/web` has 29 type errors at `HEAD`, all in files unrelated to search:
  `../desktop/__tests__/electron-test/*`, `__e2e__/drag-drop.test.ts`,
  `__e2e__/models/*`, `__e2e__/sync.test.ts`, `__e2e__/utils/test.ts`,
  `src/app.tsx`, `src/components/list-container/{index,list-profiles}.tsx`,
  `src/service-worker.dev.ts`, `src/views/recovery.tsx`.
- `apps/web/__tests__/customize-toolbar.test.ts` cannot resolve `mac-scrollbar`.
- eslint errors that exist at `HEAD`: three unused imports in
  `packages/core/src/api/lookup.ts` (`decodeHTML`, `SelectQueryBuilder`,
  `strings`), `no-extra-boolean-cast` in `packages/core/src/collections/notes.ts`
  and in `apps/web/src/components/route-container/index.tsx`
  (`!Boolean(query)`).
- Playwright specs in `apps/web/__e2e__` need a real account and are not part of
  the normal loop.

Conventions that will bite you:

- Every source file needs the exact GPL header, whose second line ends in
  `https://notesnook.com/` (with the trailing slash) or `header/header` fails.
- Core tests are `.js`/`.ts` under `packages/core/__tests__` and get a database
  from `./utils/index.ts` (`databaseTest()`).
- Core changes are invisible to `apps/web` until `npm run build` regenerates
  `packages/core/dist`; the dev server (`npm run start:web` from the repo root)
  builds core once at startup, so rebuild it after editing core.
- Strings come from `@notesnook/intl`; adding one touches `strings.ts` and the
  `.po` files, so reuse an existing string when you can.
