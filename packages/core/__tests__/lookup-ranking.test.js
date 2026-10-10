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

import { databaseTest } from "./utils/index.ts";
import { test, expect, describe } from "vitest";

/**
 * Builds a vault where each note matches the query "hello" differently, so the
 * relevance order can be asserted without depending on bm25's absolute values.
 */
async function rankingTest() {
  const db = await databaseTest();

  const titleOnly = await db.notes.add({ title: "hello world" });
  const contentOnly = await db.notes.add({
    content: { type: "tiptap", data: "<p>hello there</p>" }
  });
  const both = await db.notes.add({
    title: "hello hello",
    content: { type: "tiptap", data: "<p>hello hello hello</p>" }
  });
  const unrelated = await db.notes.add({ title: "unrelated note" });

  return { db, titleOnly, contentOnly, both, unrelated };
}

describe("lookup ranking", () => {
  test("both entry points agree on which notes match, and in what order", async () => {
    const { db } = await rankingTest();

    const ids = await db.lookup.notes("hello").ids();

    // Covered both with and without the stored search sort options: they used
    // to disagree, which made the same query rank differently per client.
    expect(ids).toStrictEqual(
      await (await db.lookup.notesWithHighlighting("hello", db.notes.all)).ids()
    );
    expect(ids).toStrictEqual(
      await (
        await db.lookup.notesWithHighlighting(
          "hello",
          db.notes.all,
          db.settings.getGroupOptions("search")
        )
      ).ids()
    );
  });

  test("ranks a match in both title and content above a title only match", async () => {
    const { db, both, titleOnly, contentOnly, unrelated } = await rankingTest();

    expect(await db.lookup.notes("hello").ids()).toStrictEqual([
      both,
      titleOnly,
      contentOnly
    ]);
    expect(await db.lookup.notes("hello").ids()).not.toContain(unrelated);
  });

  test("highlights both the title and the content of a matching note", async () => {
    const { db, both } = await rankingTest();

    const results = await db.lookup.notesWithHighlighting(
      "hello",
      db.notes.all
    );
    const { item } = await results.item(0);

    expect(item.id).toBe(both);
    expect(item.title.length).toBeGreaterThan(0);
    expect(item.content.length).toBeGreaterThan(0);
  });

  test("relevance can be reversed with the asc sort direction", async () => {
    const { db, both, titleOnly, contentOnly } = await rankingTest();

    const results = await db.lookup.notesWithHighlighting(
      "hello",
      db.notes.all,
      {
        sortBy: "relevance",
        sortDirection: "asc"
      }
    );

    expect(await results.ids()).toStrictEqual([contentOnly, titleOnly, both]);
  });

  test("finds notes despite a typo in the query", async () => {
    const { db, titleOnly, both } = await rankingTest();

    // "hllo" is missing a character and "wrold" is a transposition, neither of
    // which the trigram index can match.
    expect(await db.lookup.notes("hllo wrold").ids()).toStrictEqual([
      titleOnly
    ]);

    const singleToken = (await db.lookup.notes("hllo").ids()).sort();
    expect(singleToken).toStrictEqual([titleOnly, both].sort());
  });

  test("typo matches still carry a title for display", async () => {
    const { db, titleOnly } = await rankingTest();

    const results = await db.lookup.notesWithHighlighting(
      "hllo wrold",
      db.notes.all
    );
    const { item } = await results.item(0);

    expect(item.id).toBe(titleOnly);
    expect(item.title.length).toBeGreaterThan(0);
  });

  test("does not fuzzily match when the query is only a filter", async () => {
    const db = await databaseTest();
    const tagged = await db.notes.add({ title: "daily standup" });
    await db.notes.add({ title: "daily notes" });
    const tagId = await db.tags.add({ title: "daily" });
    await db.relations.add(
      { id: tagId, type: "tag" },
      { id: tagged, type: "note" }
    );

    // The query has no free text, so it must not fall back to matching the
    // word "daily" against every note title.
    const results = await db.lookup.notesWithHighlighting(
      "tag:daily",
      db.notes.all
    );
    expect(await results.ids()).toStrictEqual([tagged]);
  });

  test("does not return trashed notes for a typo query", async () => {
    const { db } = await rankingTest();
    const trashed = await db.notes.add({ title: "hello trashed" });
    await db.notes.moveToTrash(trashed);

    expect(await db.lookup.notes("hllo").ids()).not.toContain(trashed);
  });
});
