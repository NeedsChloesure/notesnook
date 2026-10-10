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
 * A vault where every filter field has at least one matching and one
 * non-matching note, so both outcomes can be asserted.
 */
async function filterTest() {
  const db = await databaseTest();

  const daily = await db.notes.add({ title: "daily standup" });
  const work = await db.notes.add({ title: "work report" });
  const pinned = await db.notes.add({ title: "pinned thing" });
  const favorite = await db.notes.add({ title: "zzz favorite thing" });

  // intentionally short: two character values used to be dropped entirely
  const shortTag = await db.tags.add({ title: "ab" });
  const longTag = await db.tags.add({ title: "daily" });
  const color = await db.colors.add({ title: "red", colorCode: "#ff0000" });
  const notebook = await db.notebooks.add({ title: "Notebook A" });

  await db.relations.add(
    { id: shortTag, type: "tag" },
    { id: work, type: "note" }
  );
  await db.relations.add(
    { id: longTag, type: "tag" },
    { id: daily, type: "note" }
  );
  await db.relations.add(
    { id: color, type: "color" },
    { id: daily, type: "note" }
  );
  await db.relations.add(
    { id: notebook, type: "notebook" },
    { id: work, type: "note" }
  );
  await db.notes.pin(true, pinned);
  await db.notes.favorite(true, favorite);

  return { db, daily, work, pinned, favorite };
}

const ids = (...sources) => sources.map((s) => s);

describe("lookup filters", () => {
  test("an unknown tag matches nothing instead of everything", async () => {
    const { db, daily, work, pinned, favorite } = await filterTest();

    expect(await db.lookup.notes("tag:notatag").ids()).toStrictEqual([]);
    expect(
      await (
        await db.lookup.notesWithHighlighting("tag:notatag", db.notes.all)
      ).ids()
    ).toStrictEqual([]);

    // the regression: every note in the vault was returned
    expect(await db.lookup.notes("tag:notatag").ids()).not.toStrictEqual(
      ids(favorite, pinned, work, daily).sort()
    );
  });

  test("an unknown tag does not silently disable the text search", async () => {
    const { db } = await filterTest();

    expect(await db.lookup.notes("zzz tag:notatag").ids()).toStrictEqual([]);
  });

  test("an unknown color matches nothing instead of everything", async () => {
    const { db } = await filterTest();

    expect(await db.lookup.notes("color:notacolor").ids()).toStrictEqual([]);
  });

  test("a short tag name is still applied", async () => {
    const { db, work } = await filterTest();

    expect(await db.lookup.notes("tag:ab").ids()).toStrictEqual([work]);
  });

  test("a tag filter combined with text intersects both", async () => {
    const { db, work } = await filterTest();

    expect(await db.lookup.notes("work tag:ab").ids()).toStrictEqual([work]);
    // `daily` matches the text but does not carry the `ab` tag
    expect(await db.lookup.notes("daily tag:ab").ids()).toStrictEqual([]);
  });

  test("tag names are matched case insensitively", async () => {
    const { db, daily } = await filterTest();

    expect(await db.lookup.notes("tag:Daily").ids()).toStrictEqual([daily]);
  });

  test("a filter-only query returns the notes the filter selects", async () => {
    const { db, daily, work, pinned, favorite } = await filterTest();

    expect(await db.lookup.notes("tag:daily").ids()).toStrictEqual([daily]);
    expect(await db.lookup.notes("color:red").ids()).toStrictEqual([daily]);
    expect(await db.lookup.notes("pinned:true").ids()).toStrictEqual([pinned]);
    expect(await db.lookup.notes("favorite:true").ids()).toStrictEqual([
      favorite
    ]);
    expect(await db.lookup.notes("in_notebook:true").ids()).toStrictEqual([
      work
    ]);
    expect((await db.lookup.notes("tagged:true").ids()).sort()).toStrictEqual(
      [daily, work].sort()
    );
    expect((await db.lookup.notes("tagged:false").ids()).sort()).toStrictEqual(
      [pinned, favorite].sort()
    );
  });

  test("boolean filters select the right subset", async () => {
    const { db, pinned, favorite, work, daily } = await filterTest();

    expect((await db.lookup.notes("pinned:false").ids()).sort()).toStrictEqual(
      [daily, work, favorite].sort()
    );
    expect(
      (await db.lookup.notes("archived:false").ids()).sort()
    ).toStrictEqual([daily, work, pinned, favorite].sort());
    expect(await db.lookup.notes("readonly:true").ids()).toStrictEqual([]);
  });

  test("date filters are inclusive of the filtered range", async () => {
    const { db, daily, work, pinned, favorite } = await filterTest();

    expect(
      (await db.lookup.notes("created_after:2000-01-01").ids()).sort()
    ).toStrictEqual([daily, work, pinned, favorite].sort());
    expect(
      await db.lookup.notes("created_after:2999-01-01").ids()
    ).toStrictEqual([]);
    expect(
      (await db.lookup.notes("created_before:2999-01-01").ids()).sort()
    ).toStrictEqual([daily, work, pinned, favorite].sort());
  });

  test("applying filters does not leak into the shared selector", async () => {
    const { db, daily, work, pinned, favorite } = await filterTest();
    const all = [daily, work, pinned, favorite].sort();

    expect(await db.lookup.notes("tag:daily").ids()).toStrictEqual([daily]);
    expect((await db.notes.all.ids()).sort()).toStrictEqual(all);

    expect(await db.lookup.notes("tag:ab").ids()).toStrictEqual([work]);
    expect((await db.notes.all.ids()).sort()).toStrictEqual(all);
  });

  test("a query that filters on archived can find archived notes", async () => {
    const { db, daily, work, pinned, favorite } = await filterTest();
    const archived = await db.notes.add({ title: "quarterly report" });
    await db.notes.archive(true, archived);

    // Without a scope the search covers every note, and the filter decides.
    expect(await db.lookup.notes("archived:true").ids()).toStrictEqual([
      archived
    ]);
    expect(
      (await db.lookup.notes("archived:false").ids()).sort()
    ).toStrictEqual([daily, work, pinned, favorite].sort());
    // A query that says nothing about archivedness keeps the default: the
    // notes list, which hides archived notes.
    expect(await db.lookup.notes("quarterly").ids()).toStrictEqual([]);
    expect(await db.lookup.notes("quarterly report").ids()).toStrictEqual([]);
  });

  test("a view's scope is widened only when the query filters on archived", async () => {
    const { db, daily, work, pinned, favorite } = await filterTest();
    const archived = await db.notes.add({ title: "quarterly report" });
    await db.notes.archive(true, archived);

    const matching = async (query) =>
      (
        await db.lookup.notes(
          query,
          db.lookup.searchScope(query, db.notes.all, db.notes.includingArchived)
        )
      ).ids();

    expect(await matching("archived:true")).toStrictEqual([archived]);
    expect(await matching("quarterly")).toStrictEqual([]);
    expect((await matching("archived:false")).sort()).toStrictEqual(
      [daily, work, pinned, favorite].sort()
    );

    // A scope with no sibling is left alone: notebooks, tags and colors say
    // nothing about archivedness, so the filter already reaches every note.
    expect(
      await db.lookup
        .notes(
          "archived:true",
          db.lookup.searchScope("archived:true", db.notes.all)
        )
        .ids()
    ).toStrictEqual([]);

    // The archive view forces archivedness, so a filter asking for the opposite
    // searches every note instead of nothing.
    const query = "archived:false";
    const unarchived = await (
      await db.lookup.notes(
        query,
        db.lookup.searchScope(
          query,
          db.notes.archived,
          db.notes.includingArchived
        )
      )
    ).ids();
    expect(unarchived.sort()).toStrictEqual(
      [daily, work, pinned, favorite].sort()
    );
  });

  test("favorites can be searched for archived notes", async () => {
    const { db, favorite } = await filterTest();
    const archivedFavorite = await db.notes.add({ title: "archived standup" });
    await db.notes.favorite(true, archivedFavorite);
    await db.notes.archive(true, archivedFavorite);

    // The favorites view hides archived notes, so the sibling scope is what
    // makes an archived favourite reachable, while the view's own constraint
    // (favorite == true) still applies.
    expect((await db.notes.favorites.ids()).sort()).toStrictEqual([favorite]);
    expect(
      (await db.notes.favoritesIncludingArchived.ids()).sort()
    ).toStrictEqual([favorite, archivedFavorite].sort());

    const query = "archived:true";
    expect(
      await db.lookup
        .notes(
          query,
          db.lookup.searchScope(
            query,
            db.notes.favorites,
            db.notes.favoritesIncludingArchived
          )
        )
        .ids()
    ).toStrictEqual([archivedFavorite]); // un-widened, the same query cannot match anything
    expect(
      await db.lookup.notes(query, db.notes.favorites).ids()
    ).toStrictEqual([]);

    // the highlighting entry point the views actually call behaves the same
    const results = await db.lookup.notesWithHighlighting(
      query,
      db.lookup.searchScope(
        query,
        db.notes.favorites,
        db.notes.favoritesIncludingArchived
      )
    );
    expect(await results.ids()).toStrictEqual([archivedFavorite]);
  });

  test("the widened scopes keep trashed notes out", async () => {
    const { db, daily, work, pinned, favorite } = await filterTest();
    const archived = await db.notes.add({ title: "archived note" });
    await db.notes.archive(true, archived);
    await db.notes.favorite(true, archived);
    await db.notes.moveToTrash(pinned);

    expect((await db.notes.all.ids()).sort()).toStrictEqual(
      [daily, work, favorite].sort()
    );
    expect((await db.notes.includingArchived.ids()).sort()).toStrictEqual(
      [daily, work, favorite, archived].sort()
    );
    expect(
      (await db.notes.favoritesIncludingArchived.ids()).sort()
    ).toStrictEqual([favorite, archived].sort());
  });

  test("a view can ask whether a query decides archived-ness", async () => {
    const { db } = await filterTest();

    expect(db.lookup.filtersOn("archived:true", "archived")).toBe(true);
    expect(db.lookup.filtersOn("archived:false", "archived")).toBe(true);
    expect(db.lookup.filtersOn("tag:daily", "archived")).toBe(false);
    // an unserializable value is not a filter, so the scope must stay put
    expect(db.lookup.filtersOn("archived:yes", "archived")).toBe(false);
    expect(db.lookup.filtersOn("work", "archived")).toBe(false);
    expect(db.lookup.filtersOn("tag:daily", "tag")).toBe(true);
  });

  test("filters still work in the highlighting entry point", async () => {
    const { db, daily, work } = await filterTest();

    const results = await db.lookup.notesWithHighlighting(
      "tag:daily",
      db.notes.all
    );
    expect(await results.ids()).toStrictEqual([daily]);

    const textAndFilter = await db.lookup.notesWithHighlighting(
      "work tag:ab",
      db.notes.all
    );
    expect(await textAndFilter.ids()).toStrictEqual([work]);
  });
});
