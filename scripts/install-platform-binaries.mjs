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
import fs from "node:fs";
import path from "node:path";

/*
The lockfiles in this repo are generated on an aarch64 machine, so npm records
the optional native packages (esbuild, rollup, rolldown, swc, the sqlite
bindings) for linux-arm64 only. `npm ci` installs exactly what a lockfile lists,
so on a linux-x64 host those binaries are absent and the build fails with
errors like:

    ✘ [ERROR] Cannot start service: Host version "0.21.5" does not match
      binary version "0.27.7"

(the JS package resolves some other copy's binary from further up the tree).
`npm install` does not fix it either: with a lockfile present it installs the
lockfile's tree, missing platform entries included.

This script closes that gap without touching a lockfile. For every workspace the
web build touches, it looks at the optionalDependencies that the *installed*
native modules ask for (those pin the exact version) and installs the ones for
this machine with `npm install --no-save`. On aarch64, where the lockfile
already matches the host, it finds nothing missing and does nothing.

Usage:
  node scripts/install-platform-binaries.mjs               # install
  node scripts/install-platform-binaries.mjs --dry-run     # print only
  node scripts/install-platform-binaries.mjs --platform=linux-x64
                                                           # pretend another host
*/

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const platformArg = args.find((arg) => arg.startsWith("--platform="));

// "linux-x64", "darwin-arm64", ... — the prefix esbuild, rollup and swc use for
// their platform packages. Debian/Ubuntu images are glibc, so the musl builds
// are only wanted on a musl host.
const token =
  (platformArg && platformArg.split("=")[1]) ??
  `${process.platform}-${process.arch}`;
const isMusl = !process.report?.getReport()?.header?.glibcVersionRuntime;

const directories = [
  ...fs
    .readdirSync("packages", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join("packages", entry.name)),
  "apps/web",
  "apps/desktop",
  "extensions/web-clipper",
  "servers/themes"
];

function wantsPlatformPackage(name) {
  if (!name.includes(token)) return false;
  return isMusl || !name.includes("-musl");
}

let failures = 0;

for (const directory of directories) {
  const modules = path.join(directory, "node_modules");
  if (
    !fs.existsSync(modules) ||
    !fs.existsSync(path.join(directory, "package.json"))
  )
    continue;

  const missing = new Map();
  for (const entry of fs.readdirSync(modules)) {
    const names = entry.startsWith("@")
      ? fs.readdirSync(path.join(modules, entry)).map((n) => `${entry}/${n}`)
      : [entry];

    for (const name of names) {
      const manifest = path.join(modules, name, "package.json");
      if (!fs.existsSync(manifest)) continue;

      const pkg = JSON.parse(fs.readFileSync(manifest, "utf-8"));
      for (const [dependency, version] of Object.entries(
        pkg.optionalDependencies ?? {}
      )) {
        if (!wantsPlatformPackage(dependency)) continue;
        // Already installed: nothing to do, and no reason to hit the registry.
        if (fs.existsSync(path.join(modules, dependency, "package.json")))
          continue;
        missing.set(dependency, version);
      }
    }
  }

  if (!missing.size) continue;

  const specs = [...missing].map(([name, version]) => `${name}@${version}`);
  console.log(`${directory}: ${specs.join(" ")}`);
  if (dryRun) continue;

  try {
    execFileSync(
      "npm",
      [
        "install",
        "--no-save",
        // bootstrap.mjs installs with --legacy-peer-deps; match it so this
        // cannot fail on a peer conflict the rest of the install ignores.
        "--legacy-peer-deps",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        ...specs
      ],
      { cwd: directory, stdio: "inherit" }
    );
  } catch (error) {
    failures++;
    console.error(
      `${directory}: failed to install platform binaries`,
      error.message
    );
  }
}

if (!failures) console.log(`Platform binaries for ${token}: ok.`);
process.exitCode = failures ? 1 : 0;
