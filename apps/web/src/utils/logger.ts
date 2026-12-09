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

import { initialize, logger as _logger, logManager } from "@notesnook/core";
import { NoopLogger } from "@notesnook/logger";
import { createWriteStream } from "./stream-saver";
import type { LogRow } from "./log-export";
import { sanitizeFilename } from "@notesnook/common";
import { createDialect } from "../common/sqlite";
import { isFeatureSupported } from "./feature-check";

let logger: typeof _logger = new NoopLogger();
async function initializeLogger() {
  const multiTab = !!globalThis.SharedWorker && isFeatureSupported("opfs");
  await initialize(
    {
      dialect: (name, init) =>
        createDialect({
          name,
          init,
          async: !isFeatureSupported("opfs"),
          multiTab,
          encrypted: false
        }),
      ...(IS_DESKTOP_APP || isFeatureSupported("opfs")
        ? { journalMode: "WAL", lockingMode: "exclusive" }
        : {
            journalMode: "MEMORY",
            lockingMode: "exclusive"
          }),
      tempStore: "memory",
      synchronous: "normal",
      pageSize: 8192,
      cacheSize: -32000,
      skipInitialization: !IS_DESKTOP_APP && multiTab
    },
    false
  );
  logger = _logger.scope("notesnook-web");
}

const LOG_PAGE_SIZE = 20000;
// Deflate level 1 is several times faster than the default level and still
// compresses log text well.
const LOG_COMPRESSION_LEVEL = 1;

async function downloadLogs() {
  if (!logManager) return;
  const { createZipStream } = await import("./streams/zip-stream");
  const { LogPageReader, createLogFileStream, rowDateKey } = await import(
    "./log-export"
  );

  // Logs are read page by page in chronological order. Each day is written to
  // the zip as a stream, so only one small page and one batch stay in memory.
  const pages = new LogPageReader((afterRowId) =>
    logManager!.getPage(afterRowId, LOG_PAGE_SIZE)
  );

  let buffer: LogRow[] = [];
  const fill = async () => {
    if (buffer.length > 0) return true;
    const page = await pages.nextPage();
    if (!page) return false;
    buffer = page;
    return true;
  };

  const zip = createZipStream();
  const entryWriter = zip.writable.getWriter();
  const saving = zip.readable.pipeTo(
    await createWriteStream("notesnook-logs.zip")
  );

  const usedNames = new Set<string>();
  try {
    while (await fill()) {
      const key = rowDateKey(buffer[0]);
      const first = buffer.shift()!;
      // Rows of other days stay in the buffer for the next file.
      const readRows = async () => {
        if (!(await fill())) return undefined;
        const end = buffer.findIndex((row) => rowDateKey(row) !== key);
        if (end === 0) return undefined;
        return end === -1 ? buffer.splice(0) : buffer.splice(0, end);
      };
      // A repeated day (system clock change) gets its own suffix instead of
      // being dropped by the zip writer.
      let name = key;
      for (let i = 2; usedNames.has(name); ++i) name = `${key}-${i}`;
      usedNames.add(name);
      await entryWriter.write({
        path: sanitizeFilename(name, { replacement: "-" }) + ".log",
        data: createLogFileStream(readRows, first),
        compressionLevel: LOG_COMPRESSION_LEVEL
      });
    }
    await entryWriter.close();
  } catch (e) {
    await entryWriter.abort(e).catch(() => {});
    await saving.catch(() => {});
    throw e;
  }
  await saving;
}

async function clearLogs() {
  if (!logManager) return;

  await logManager.clear();
}

export { initializeLogger, logger, downloadLogs, clearLogs };
