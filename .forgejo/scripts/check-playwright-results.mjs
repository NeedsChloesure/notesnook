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
import { webKnownFailures } from "../known-failures.mjs";

// Reads Playwright's JSON report and decides the run the same way the vitest
// checker does: a test that is not on the allowlist and did not pass fails the
// run, while allowlisted ones are printed and still reported as failures.
//
// Usage: node check-playwright-results.mjs <results.json>
const path = process.argv[2];
if (!path) {
  console.error("usage: node check-playwright-results.mjs <results.json>");
  process.exit(2);
}
if (!existsSync(path)) {
  console.error(`${path} does not exist: the suite did not write a report`);
  process.exit(1);
}

const report = JSON.parse(readFileSync(path, "utf8"));

const failures = [];
const totals = { passed: 0, failed: 0, flaky: 0 };

function walk(suite, titles, file) {
  const suiteFile = suite.file ?? file;
  const chain = suite.title ? [...titles, suite.title] : titles;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      // Playwright's per-test status already accounts for retries: "flaky" did
      // pass on a retry, "skipped" was never run (a test.skip/test.fixme, like
      // the suite's TODO entries) and is not a failure of this run.
      if (test.status === "skipped") continue;
      if (test.status === "expected" || test.status === "flaky") {
        totals.passed++;
        if (test.status === "flaky") totals.flaky++;
        continue;
      }
      totals.failed++;
      failures.push({
        file: suiteFile ?? "",
        name: [...chain, spec.title].join(" > ")
      });
    }
  }
  for (const child of suite.suites ?? []) walk(child, chain, suiteFile);
}

for (const suite of report.suites ?? []) walk(suite, [], undefined);

const matches = (failure, entry) =>
  failure.file.endsWith(entry.file) &&
  (!entry.test || failure.name.includes(entry.test));

const known = failures.filter((failure) =>
  webKnownFailures.some((entry) => matches(failure, entry))
);
const unexpected = failures.filter(
  (failure) => !webKnownFailures.some((entry) => matches(failure, entry))
);

console.log(
  `${totals.passed} test(s) passed, ${known.length} known failure(s), ` +
    `${unexpected.length} unexpected failure(s)`
);
if (totals.flaky > 0)
  console.log(
    `${totals.flaky} of those passed only on a retry (playwright reported them as flaky)`
  );

if (known.length > 0) {
  console.log(
    "\nknown failures seen (allowlisted in .forgejo/known-failures.mjs):"
  );
  for (const failure of known) {
    const entry = webKnownFailures.find((candidate) =>
      matches(failure, candidate)
    );
    console.log(
      `  KNOWN  ${failure.name}\n         ${failure.file}\n         reason: ${entry.reason}`
    );
  }
}

for (const entry of webKnownFailures) {
  const seen = failures.some((failure) => matches(failure, entry));
  if (!seen)
    console.log(
      `::notice::known failure no longer seen, remove it from the list: ${
        entry.test ?? entry.file
      }`
    );
}

if (unexpected.length > 0) {
  console.log("\nunexpected failures:");
  for (const failure of unexpected) {
    console.log(`  FAIL   ${failure.name}\n         ${failure.file}`);
  }
}

if (totals.passed === 0 && totals.failed === 0) {
  console.error("\nno tests were collected");
  process.exit(1);
}
process.exit(unexpected.length > 0 ? 1 : 0);
