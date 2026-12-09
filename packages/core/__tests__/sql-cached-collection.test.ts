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

import { describe, expect, test } from "vitest";
import { databaseTest } from "./utils/index.js";

async function collect(collection: {
  unsynced(
    chunkSize: number
  ): IterableIterator<unknown[]> | AsyncIterableIterator<unknown[]>;
}) {
  const items: any[] = [];
  for await (const chunk of collection.unsynced(100)) items.push(...chunk);
  return items;
}

describe("SQLCachedCollection.unsynced", () => {
  test("collects a row that another tab wrote straight into SQL", async () => {
    const db = await databaseTest();
    await db.settings.setSideBarOrder("routes", ["notes"]);

    const row = await db
      .sql()
      .selectFrom("settings")
      .selectAll()
      .executeTakeFirstOrThrow();

    // Remove it from this tab's cache and from SQL, so the cache is empty.
    await db.settings.collection.delete([row.id]);
    expect(db.settings.collection.count()).toBe(0);

    // Another tab writes the row; this tab's cache never sees it.
    await db.sql()
      .insertInto("settings")
      .values({ ...row, synced: false })
      .execute();

    expect(await db.settings.collection.unsyncedCount()).toBe(1);
    const items = await collect(db.settings.collection);
    expect(items.map((i) => i.id)).toEqual([row.id]);
  });

  test("does not collect rows that SQL already marks as synced", async () => {
    const db = await databaseTest();
    await db.settings.setSideBarOrder("routes", ["notes"]);

    // What collector.ts does after a push: raw SQL only, cache untouched.
    await db.sql().updateTable("settings").set({ synced: true }).execute();

    expect(await db.settings.collection.unsyncedCount()).toBe(0);
    expect(await collect(db.settings.collection)).toHaveLength(0);
  });
});
