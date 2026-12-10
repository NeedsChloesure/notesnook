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

import { describe, expect, it } from "vitest";
import { LogLevel } from "@notesnook/logger";
import { format } from "../../../packages/logger/src/reporters/console";
import {
  LogRow,
  createLogFileStream,
  toDateKey
} from "../src/utils/log-export";

function makeRows(count: number): LogRow[] {
  const rows: LogRow[] = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      timestamp: Date.UTC(2026, 11, 9, 10, 0, 0) + i * 3,
      message: i % 7 === 0 ? "" : `message ${i}`,
      level: (i % 6) as LogLevel,
      scope: i % 3 === 0 ? "notesnook-web" : undefined,
      elapsed: i,
      extras: i % 4 === 0 ? { hash: `h${i}`, type: "image" } : undefined
    });
  }
  return rows;
}

async function collect(
  rows: LogRow[],
  linesPerBatch?: number
): Promise<string> {
  let index = 1;
  const readRows = async () => {
    if (index >= rows.length) return undefined;
    const page = rows.slice(index, index + 3);
    index += page.length;
    return page;
  };
  const stream = createLogFileStream(readRows, rows[0], linesPerBatch);
  const decoder = new TextDecoder();
  let text = "";
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

describe("log export", () => {
  it("writes the same text as the old one-string build", async () => {
    const rows = makeRows(5000);
    const expected = rows.map((row) => format(row)).join("\n");
    expect(await collect(rows)).toBe(expected);
  });

  it("keeps line breaks correct across small chunks", async () => {
    const rows = makeRows(5000);
    const expected = rows.map((row) => format(row)).join("\n");
    // small batches force many chunks, one per batch
    expect(await collect(rows, 4)).toBe(expected);
  });

  it("names files after the local date", () => {
    expect(toDateKey(Date.UTC(2026, 11, 9, 10, 0, 0))).toBe("2026-12-9");
  });

  it("pages rows in order", async () => {
    const rows = makeRows(25);
    let calls = 0;
    const reader = new (await import("../src/utils/log-export")).LogPageReader(
      async (cursor) => {
        calls++;
        const start = cursor ? cursor.rowid : 0;
        const page = rows.slice(start, start + 10);
        if (page.length === 0) return undefined;
        const last = page[page.length - 1];
        return {
          logs: page,
          nextCursor: { timestamp: last.timestamp, rowid: start + page.length }
        };
      }
    );
    const read: LogRow[] = [];
    let page = await reader.nextPage();
    while (page) {
      read.push(...page);
      page = await reader.nextPage();
    }
    expect(read).toEqual(rows);
    // 3 pages of rows + the empty page that marks the end
    expect(calls).toBe(4);
  });

  it("exports the same rows byte for byte on every run", async () => {
    const rows = makeRows(5000);
    expect(await collect(rows, 7)).toBe(await collect(rows, 7));
  });
});
