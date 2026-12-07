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
import { existsSync, readFileSync, appendFileSync } from "node:fs";

// Names the tests a suite iteration failed and the ones that only passed on a
// retry, so flakiness is visible per iteration instead of collapsing into the
// checker's pass/fail. The allowlist decision stays in
// .forgejo/scripts/check-playwright-results.mjs; this only reports.
//
// Usage: node playwright-flakes.mjs <results.json> [iteration-label]

const path = process.argv[2];
const label = process.argv[3] ?? "1";
if (!path || !existsSync(path)) {
  console.error(`${path} does not exist: the suite did not write a report`);
  process.exit(1);
}

const report = JSON.parse(readFileSync(path, "utf8"));
const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0 };
const failed = [];
const flaky = [];

function walk(suite, titles, file) {
  const suiteFile = suite.file ?? file;
  const chain = suite.title ? [...titles, suite.title] : titles;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const name = [...chain, spec.title].join(" > ");
      if (test.status === "skipped") {
        counts.skipped++;
      } else if (test.status === "expected") {
        counts.passed++;
      } else if (test.status === "flaky") {
        counts.passed++;
        counts.flaky++;
        flaky.push({
          name,
          file: suiteFile ?? "",
          attempts: (test.results ?? []).map((result) => result.status)
        });
      } else {
        counts.failed++;
        failed.push({ name, file: suiteFile ?? "" });
      }
    }
  }
  for (const child of suite.suites ?? []) walk(child, chain, suiteFile);
}

for (const suite of report.suites ?? []) walk(suite, [], undefined);

const lines = [
  `iteration ${label}: ${counts.passed} passed, ${counts.failed} failed, ` +
    `${counts.flaky} flaky, ${counts.skipped} skipped`
];
for (const test of flaky)
  lines.push(
    `  FLAKY  ${test.name} (${test.file}) attempts: ${test.attempts.join(" -> ")}`
  );
for (const test of failed) lines.push(`  FAILED ${test.name} (${test.file})`);

const text = lines.join("\n");
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `\n### Suite iteration ${label}\n\n\`\`\`\n${text}\n\`\`\`\n`
  );
