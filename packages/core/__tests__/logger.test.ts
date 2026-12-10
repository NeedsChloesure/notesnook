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

import { describe, it, expect } from "vitest";
import { initialize, logManager, logger, format } from "../src/logger.js";
import { SqliteDialect } from "@streetwriters/kysely";
import BetterSQLite3 from "better-sqlite3-multiple-ciphers";
import { LogMessage, NoopLogger } from "@notesnook/logger";
import { delay } from "./utils/index.js";

let sqlite: BetterSQLite3.Database | undefined;
async function initializeLogger() {
  const database = BetterSQLite3(":memory:").unsafeMode(true);
  sqlite = database;
  await initialize(
    {
      dialect: (name) => new SqliteDialect({ database }),
      journalMode: "WAL",
      lockingMode: "exclusive",
      tempStore: "memory",
      synchronous: "normal",
      pageSize: 8192,
      cacheSize: -32000
    },
    true
  );
}

describe("Logger", () => {
  it("should initialize the logger", async () => {
    await initializeLogger();
    expect(logger).not.toBeInstanceOf(NoopLogger);
    expect(logManager).toBeDefined();
  });

  it("should log messages to the database", async () => {
    await initializeLogger();
    logger.log("Test message");
    await delay(500);
    const logs = await logManager?.get();
    expect(logs).toBeDefined();
    expect(logs?.length).toBe(1);
    expect(logs?.[0].logs[0].message).toBe("Test message");
  });

  it("should read logs page by page", async () => {
    await initializeLogger();
    for (let i = 0; i < 5; ++i) logger.log(`Page message ${i}`);
    await delay(500);

    const first = await logManager?.getPage(undefined, 2);
    expect(first?.logs.map((l) => l.message)).toEqual([
      "Page message 0",
      "Page message 1"
    ]);
    expect(first?.logs[0].date).toBeDefined();

    const second = await logManager?.getPage(first!.nextCursor, 2);
    expect(second?.logs.map((l) => l.message)).toEqual([
      "Page message 2",
      "Page message 3"
    ]);

    const last = await logManager?.getPage(second!.nextCursor, 2);
    expect(last?.logs.map((l) => l.message)).toEqual(["Page message 4"]);
  });

  it("should page logs by timestamp when rowids are out of order", async () => {
    await initializeLogger();
    const db = sqlite!;
    const day = "2026-12-5";
    const base = Date.now() - 60 * 60 * 1000;
    const insert = db.prepare(
      "INSERT INTO logs (timestamp, message, level, date) VALUES (?, ?, ?, ?)"
    );
    // The writer buffers lines and flushes them on a timer, so rows reach the
    // database out of timestamp order. Insert them that way on purpose.
    const order = [2, 0, 4, 1, 3];
    for (const i of order) insert.run(base + i * 1000, `message ${i}`, 3, day);

    const read: string[] = [];
    let page = await logManager!.getPage(undefined, 2);
    while (page) {
      read.push(...page.logs.map((l) => l.message));
      page = await logManager!.getPage(page.nextCursor, 2);
    }
    expect(read).toEqual([
      "message 0",
      "message 1",
      "message 2",
      "message 3",
      "message 4"
    ]);

    // The same order the old one-shot exporter produced with `get()`.
    const legacy = (await logManager!.get())[0].logs.map((l) => l.message);
    expect(legacy).toEqual(read);

    // Two exports of the same day must be identical.
    const render = async () => {
      const lines: string[] = [];
      let next = await logManager!.getPage(undefined, 2);
      while (next) {
        lines.push(...next.logs.map((l) => format(l as LogMessage)));
        next = await logManager!.getPage(next.nextCursor, 2);
      }
      return lines.join("\n");
    };
    expect(await render()).toBe(await render());
  });

  it("should clear all logs from the database", async () => {
    await initializeLogger();
    logger.log("Test message 1");
    logger.log("Test message 2");
    logger.log("Test message 3");
    await delay(500);
    await logManager?.clear();
    const logs = await logManager?.get();
    expect(logs).toBeDefined();
    expect(logs?.length).toBe(0);
  });

  it("should delete logs with a specific key from the database", async () => {
    await initializeLogger();
    logger.log("Test message 1");
    logger.log("Test message 2");
    logger.log("Test message 3");
    await delay(500);
    const keyToDelete = (await logManager?.get())?.[0]?.key;
    await logManager?.delete(keyToDelete!);
    const logsAfterDeletion = await logManager?.get();
    expect(logsAfterDeletion).toBeDefined();
    expect(logsAfterDeletion?.length).toBe(0);
  });
});
