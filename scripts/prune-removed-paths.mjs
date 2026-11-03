/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/
import { execFileSync } from "node:child_process";

/*
Paths this fork removed on purpose (see "Removed on purpose" in AGENTS.md).

`-X ours` and the conflict resolution in the sync workflow keep a *conflicting*
file deleted, but they cannot see a resurrection: when upstream adds a brand new
file under a path this fork deleted (e.g. new hooks under `.husky/`, a new
android/ios workflow), there is no conflict at all — the file simply merges in,
and the fork's deletion is undone silently. Run this after every upstream merge
to drop them again.

An entry ending in `/` matches a whole directory (so future additions are
covered too), an entry with `*` matches within one path segment, anything else
must match exactly.
*/
const REMOVED_PATHS = [
  // Removed in 36231cb2e. Upstream keeps adding new hook files here.
  ".husky/",
  ".commitlintrc.js",

  // Deployment moved to Cloudflare Workers; see apps/web/wrangler.jsonc.
  "apps/web/functions/",

  // Mobile/desktop/docs publishing is not maintained in this fork
  // (278c2fb13, e4e2eeb23, 24952838f). Globs so new workflows are pruned too.
  // The preview workflows were split into *.preview.build/publish.yml in
  // 3.4.12, so match the whole family rather than one filename each.
  ".github/workflows/android.*",
  ".github/workflows/ios.*",
  ".github/workflows/desktop.preview*",
  ".github/workflows/desktop.publish*",
  ".github/workflows/desktop.tests*",
  ".github/workflows/monograph*",
  ".github/workflows/theme-builder*",
  ".github/workflows/themes*",
  ".github/workflows/vericrypt*",
  ".github/workflows/help.*",
  ".github/workflows/web.preview*",
  ".github/workflows/web.publish*",
  ".github/workflows/nscurl.test.yml",

  // Only the preview/publish workflows above used this composite action.
  ".github/actions/verify-pr-meta/"
];

const dryRun = process.argv.includes("--dry-run");

const root = run("git", ["rev-parse", "--show-toplevel"]).trim();

const matchers = REMOVED_PATHS.map(toMatcher);
const present = run("git", ["ls-files", "-z"], root)
  .split("\0")
  .filter(Boolean)
  .filter((path) => matchers.some((matches) => matches(path)));

if (!present.length) {
  console.log("[prune] no fork-removed paths present");
  process.exit(0);
}

for (const path of present)
  console.log(`[prune] ${dryRun ? "would remove" : "removing"} ${path}`);

if (!dryRun)
  execFileSync(
    "git",
    ["rm", "-r", "-q", "-f", "--ignore-unmatch", "--", ...present],
    { cwd: root, stdio: "inherit" }
  );

function run(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
}

function toMatcher(entry) {
  if (entry.endsWith("/")) return (path) => path.startsWith(entry);
  if (entry.includes("*")) {
    const pattern = entry
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^/]*");
    const regex = new RegExp(`^${pattern}$`);
    return (path) => regex.test(path);
  }
  return (path) => path === entry;
}
