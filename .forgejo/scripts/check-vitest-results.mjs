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
import { readFileSync } from "node:fs";

// Turns vitest's JSON report into a pass/fail answer that does not depend on
// the human-readable reporter's formatting: a run that collected no tests is a
// failure, not a green job.
//
// Usage: node check-vitest-results.mjs <results.json>
const path = process.argv[2];
if (!path) {
  console.error("usage: node check-vitest-results.mjs <results.json>");
  process.exit(2);
}

const { numTotalTests, numPassedTests, numFailedTests } = JSON.parse(
  readFileSync(path, "utf8")
);
console.log(
  `${numPassedTests ?? 0}/${numTotalTests ?? 0} tests passed, ${
    numFailedTests ?? 0
  } failed`
);
if (!numTotalTests || numFailedTests > 0) process.exit(1);
