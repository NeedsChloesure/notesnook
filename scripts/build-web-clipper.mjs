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
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const CLIPPER_DIR = path.join(root, "extensions", "web-clipper");
const BUILD_DIR = path.join(CLIPPER_DIR, "build");
// The web clipper is served as a downloadable asset from the web app. Vite copies
// everything in `apps/web/public` into the web app's build output, so placing the
// zip here makes it available for download from the web app.
const OUT_ZIP = path.join(root, "apps", "web", "public", "web-clipper.zip");

async function main() {
  console.log("[web-clipper] Building chrome (MV3) extension...");
  await run("node", ["build-utils/build.js"], CLIPPER_DIR, {
    MANIFEST_VERSION: "3",
    NODE_ENV: "production",
    BABEL_ENV: "production",
    ASSET_PATH: "/"
  });

  if (!fs.existsSync(BUILD_DIR)) {
    throw new Error(`Web clipper build output not found at ${BUILD_DIR}`);
  }

  console.log("[web-clipper] Zipping extension...");
  const files = [];
  for (const file of walk(BUILD_DIR)) {
    // Do not ship source maps with the downloadable extension.
    if (file.endsWith(".map")) continue;
    files.push({
      name: path.relative(BUILD_DIR, file).split(path.sep).join("/"),
      path: file
    });
  }

  writeZip(OUT_ZIP, files);
  console.log(
    `[web-clipper] Wrote ${OUT_ZIP} (${files.length} files, ${(
      fs.statSync(OUT_ZIP).size / 1024
    ).toFixed(1)} KB)`
  );
}

function run(command, args, cwd, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      shell: true,
      stdio: "inherit"
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited with code ${code}`));
    });
  });
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(fullPath);
    else yield fullPath;
  }
}

/* -------- Minimal, dependency-free ZIP writer -------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let crc = -1;
  for (let i = 0; i < buf.length; i++)
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function dosDateTime() {
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date =
    (((d.getFullYear() - 1980) & 0x7f) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function writeUIntLE(buf, value, offset, bytes) {
  for (let i = 0; i < bytes; i++) buf[offset + i] = (value >>> (8 * i)) & 0xff;
}

function writeZip(outPath, entries) {
  const { time, date } = dosDateTime();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const data = fs.readFileSync(entry.path);
    const nameBuffer = Buffer.from(entry.name, "utf-8");
    const crc = crc32(data);
    const compressed = zlib.deflateRawSync(data, { level: 9 });

    // Local file header
    const local = Buffer.alloc(30 + nameBuffer.length);
    writeUIntLE(local, 0x04034b50, 0, 4); // signature
    writeUIntLE(local, 20, 4, 2); // version needed
    writeUIntLE(local, 0, 6, 2); // flags
    writeUIntLE(local, 8, 8, 2); // method: deflate
    writeUIntLE(local, time, 10, 2);
    writeUIntLE(local, date, 12, 2);
    writeUIntLE(local, crc, 14, 4);
    writeUIntLE(local, compressed.length, 18, 4);
    writeUIntLE(local, data.length, 22, 4);
    writeUIntLE(local, nameBuffer.length, 26, 2);
    writeUIntLE(local, 0, 28, 2); // extra length
    nameBuffer.copy(local, 30);
    localParts.push(local, compressed);

    // Central directory header
    const central = Buffer.alloc(46 + nameBuffer.length);
    writeUIntLE(central, 0x02014b50, 0, 4); // signature
    writeUIntLE(central, 20, 4, 2); // version made by
    writeUIntLE(central, 20, 6, 2); // version needed
    writeUIntLE(central, 0, 8, 2); // flags
    writeUIntLE(central, 8, 10, 2); // method
    writeUIntLE(central, time, 12, 2);
    writeUIntLE(central, date, 14, 2);
    writeUIntLE(central, crc, 16, 4);
    writeUIntLE(central, compressed.length, 20, 4);
    writeUIntLE(central, data.length, 24, 4);
    writeUIntLE(central, nameBuffer.length, 28, 2);
    writeUIntLE(central, 0, 30, 2); // extra length
    writeUIntLE(central, 0, 32, 2); // comment length
    writeUIntLE(central, 0, 34, 2); // disk number start
    writeUIntLE(central, 0, 36, 2); // internal file attrs
    writeUIntLE(central, 0, 38, 4); // external file attrs
    writeUIntLE(central, offset, 42, 4); // local header offset
    nameBuffer.copy(central, 46);
    centralParts.push(central);

    offset += local.length + compressed.length;
  }

  const localBuffer = Buffer.concat(localParts);
  const centralBuffer = Buffer.concat(centralParts);

  // End of central directory
  const end = Buffer.alloc(22);
  writeUIntLE(end, 0x06054b50, 0, 4); // signature
  writeUIntLE(end, 0, 4, 2); // disk number
  writeUIntLE(end, 0, 6, 2); // disk with central dir
  writeUIntLE(end, entries.length, 8, 2); // entries on this disk
  writeUIntLE(end, entries.length, 10, 2); // total entries
  writeUIntLE(end, centralBuffer.length, 12, 4);
  writeUIntLE(end, localBuffer.length, 16, 4); // central dir offset
  writeUIntLE(end, 0, 20, 2); // comment length

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.concat([localBuffer, centralBuffer, end]));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
