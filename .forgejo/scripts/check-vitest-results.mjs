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
along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/
import { existsSync, readFileSync } from "node:fs";
import { coreKnownFailures } from "../known-failures.mjs";

// Reads vitest's JSON report and decides the run from it, so the result does
// not depend on the human-readable reporter's formatting:
//   - nothing collected            -> failure (a green run with no tests)
//   - a failure that is not on the allowlist -> failure
//   - only allowlisted failures    -> success, but every one of them is printed
//
// Usage: node check-vitest-results.mjs <results.json>
const path = process.argv[2];
if (!path) {
  console.error("usage: node check-vitest-results.mjs <results.json>");
  process.exit(2);
}
if (!existsSync(path)) {
  console.error(`${path} does not exist: the suite did not write a report`);
  process.exit(1);
}

const report = JSON.parse(readFileSync(path, "utf8"));
const failures = [];
for (const file of report.testResults ?? []) {
  for (const assertion of file.assertionResults ?? []) {
    if (assertion.status !== "failed") continue;
    failures.push({
      file: file.name ?? "",
      name: [...(assertion.ancestorTitles ?? []), assertion.title].join(" > ")
    });
  }
}

const matches = (failure, entry) =>
  failure.file.endsWith(entry.file) &&
  (!entry.test || failure.name.includes(entry.test));

const known = failures.filter((failure) =>
  coreKnownFailures.some((entry) => matches(failure, entry))
);
const unexpected = failures.filter(
  (failure) => !coreKnownFailures.some((entry) => matches(failure, entry))
);

console.log(
  `${report.numPassedTests ?? 0}/${report.numTotalTests ?? 0} tests passed, ` +
    `${known.length} known failure(s), ${unexpected.length} unexpected failure(s)`
);

if (known.length > 0) {
  console.log(
    "\nknown failures seen (allowlisted in .forgejo/known-failures.mjs):"
  );
  for (const failure of known) {
    const entry = coreKnownFailures.find((candidate) =>
      matches(failure, candidate)
    );
    console.log(
      `  KNOWN  ${failure.name}\n         ${failure.file}\n         reason: ${entry.reason}`
    );
  }
}

for (const entry of coreKnownFailures) {
  const seen = failures.some((failure) => matches(failure, entry));
  const listed = entry.test ?? entry.file;
  if (!seen)
    console.log(
      `::notice::known failure no longer seen, remove it from the list: ${listed}`
    );
}

if (unexpected.length > 0) {
  console.log("\nunexpected failures:");
  for (const failure of unexpected) {
    console.log(`  FAIL   ${failure.name}\n         ${failure.file}`);
  }
}

if (!report.numTotalTests) {
  console.error("\nno tests were collected");
  process.exit(1);
}
process.exit(unexpected.length > 0 ? 1 : 0);
