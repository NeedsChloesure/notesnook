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
import { writeFileSync } from "node:fs";

// Writes the Playwright storage state the web suite boots the app with.
//
// A TEST build of the web app hardcodes the official hosts (getHostUrl() in
// apps/web/src/utils/constants.ts falls back to the default when IS_TESTING),
// so the suite's `serverUrls` setting is seeded into localStorage before the
// app starts instead of changing application code. The addresses are the ones
// start-local-stack.sh forwards onto the job container's localhost.
//
// Usage: node web-storage-state.mjs <out-file>
const out = process.argv[2];
if (!out) {
  console.error("usage: node web-storage-state.mjs <out-file>");
  process.exit(2);
}

const serverUrls = {
  API_HOST: "http://localhost:5264",
  AUTH_HOST: "http://localhost:8264",
  SSE_HOST: "http://localhost:7264",
  MONOGRAPH_HOST: "http://localhost:6264"
};

writeFileSync(
  out,
  JSON.stringify(
    {
      cookies: [],
      origins: [
        {
          origin: "http://localhost:3000",
          localStorage: [
            { name: "serverUrls", value: JSON.stringify(serverUrls) }
          ]
        }
      ]
    },
    null,
    2
  )
);
console.log(`wrote ${out}`);
