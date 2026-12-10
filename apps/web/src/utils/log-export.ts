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

import { format } from "@notesnook/logger";
import type { LogMessage } from "@notesnook/logger";

/** A log row as it is stored in the database. */
export type LogRow = LogMessage & { date?: string | null; rowid?: number };

/** Number of lines that are joined and encoded into one chunk. */
const LINES_PER_BATCH = 4096;

/** Local date key, in the same format the logger writes to the database. */
export function toDateKey(timestamp: number) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/**
 * Streams the text of one log file: `first` followed by the rows that `readRows`
 * returns. Rows are formatted and encoded in small batches, so only one batch is
 * in memory at a time and no huge string is built. `readRows` is awaited once per
 * page, not once per line.
 */
export function createLogFileStream(
  readRows: () => Promise<LogRow[] | undefined>,
  first: LogRow,
  linesPerBatch = LINES_PER_BATCH
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const queue: LogRow[] = [first];
  let isFirstBatch = true;

  async function readBatch() {
    while (queue.length < linesPerBatch) {
      const rows = await readRows();
      if (!rows) break;
      for (const row of rows) queue.push(row);
    }
    if (queue.length === 0) return;
    const batch = queue.splice(0, linesPerBatch);
    const text =
      (isFirstBatch ? "" : "\n") + batch.map((row) => format(row)).join("\n");
    isFirstBatch = false;
    return encoder.encode(text);
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await readBatch();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    }
  });
}

/** Position of the last row of a page, in the order the pages are read. */
export type LogCursor = { timestamp: number; rowid: number };

export type LogPage = { logs: LogRow[]; nextCursor: LogCursor };

/**
 * Reads log rows in pages, in timestamp order (insertion order breaks ties).
 * The next page is requested right away, so a database round trip is hidden
 * behind formatting and encoding of the current page.
 */
export class LogPageReader {
  private cursor?: LogCursor;
  private pending?: Promise<LogPage | undefined>;
  private exhausted = false;

  constructor(
    private readonly readPage: (
      after?: LogCursor
    ) => Promise<LogPage | undefined>
  ) {}

  private requestPage() {
    const pending = this.readPage(this.cursor).then((page) => {
      if (page && page.logs.length > 0) this.cursor = page.nextCursor;
      return page;
    });
    this.pending = pending;
    return pending;
  }

  async nextPage(): Promise<LogRow[] | undefined> {
    if (this.exhausted) return undefined;
    const page = await (this.pending || this.requestPage());
    this.pending = undefined;
    if (!page || page.logs.length === 0) {
      this.exhausted = true;
      return undefined;
    }
    this.requestPage();
    return page.logs;
  }
}

/** Day key of a row, with a fallback for rows written before the date column. */
export function rowDateKey(row: LogRow) {
  return row.date || toDateKey(row.timestamp);
}
