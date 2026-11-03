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

import { match } from "fuzzyjs";
import { decodeHTML, escapeAttribute, escapeText } from "entities";
import Database from "./index.js";
import {
  HighlightedResult,
  Item,
  Match,
  Note,
  Notebook,
  Reminder,
  SortOptions,
  TrashItem
} from "../types.js";
import {
  DatabaseSchema,
  RawDatabaseSchema,
  isFalse
} from "../database/index.js";
import {
  AnyColumnWithTable,
  Expression,
  ExpressionBuilder,
  Kysely,
  SelectQueryBuilder,
  SqlBool,
  sql
} from "@streetwriters/kysely";
import { FilteredSelector } from "../database/sql-collection.js";
import { VirtualizedGrouping } from "../utils/virtualized-grouping.js";
import { logger } from "../logger.js";
import { rebuildSearchIndex } from "../database/fts.js";
import {
  QueryExpression,
  QueryTokens,
  hasShortTerms,
  serializeExpression,
  transformQuery
} from "../utils/query-transformer.js";
import { getSortSelectors, groupArray } from "../utils/grouping.js";
import { fuzzy } from "../utils/fuzzy.js";
import {
  FtsMatch,
  MAX_FUZZY_RESULTS,
  RankedMatch,
  fuzzyTitleMatches,
  mergeSearchMatches,
  orderMatchesByRelevance,
  removeDiacritics
} from "../utils/search-ranking.js";
import { extractMatchingBlocks } from "../utils/html-parser.js";
import { Parser } from "htmlparser2";
import { strings } from "@notesnook/intl";

type SearchResults<T> = {
  sorted: (sortOptions?: SortOptions) => Promise<VirtualizedGrouping<T>>;
  items: (limit?: number, sortOptions?: SortOptions) => Promise<T[]>;
  ids: (limit?: number, sortOptions?: SortOptions) => Promise<string[]>;
};

type FuzzySearchField<T> = {
  weight?: number;
  name: keyof T;
  column: AnyColumnWithTable<DatabaseSchema, keyof DatabaseSchema>;
  ignore?: boolean;
};

/**
 * Every `field:value` filter the query syntax understands. `title` and
 * `content` hold search text rather than filters, and `filters` is how many
 * filters the query has.
 */
type QueryFilterField = Exclude<
  keyof ReturnType<typeof transformQuery>,
  "title" | "content" | "filters"
>;

const MATCH_TAG_NAME = "nn-search-result";
const MATCH_TAG_REGEX = new RegExp(
  `<${MATCH_TAG_NAME}\\s+id="(.+?)">(.*?)<\\/${MATCH_TAG_NAME}>`,
  "gm"
);
export default class Lookup {
  constructor(private readonly db: Database) {}

  /**
   * Whether `query` carries a `field:value` filter for `field`, eg.
   * `archived:true`.
   *
   * A search scope decides which notes a query can ever see, and some scopes
   * hide notes: `notes.all` hides archived ones, so `archived:true` run against
   * it would be asking for notes that were removed before the query ran. Only
   * the caller knows what its scope hides, so it asks this and widens the
   * scope it searches in.
   */
  filtersOn(query: string, field: QueryFilterField) {
    const value = transformQuery(query)[field];
    return value !== null && value !== undefined;
  }

  /**
   * The notes a search should run against.
   *
   * A scope decides which notes a search can ever see, and some scopes hide
   * notes: `notes.all` and `notes.favorites` hide archived ones, `notes.archived`
   * hides everything else. A filter in the query has to outrank that, or
   * `archived:true` would be asking for notes the scope removed before the
   * query ran. Pass the view's scope plus the same scope with archived notes
   * left in, and this picks between them from the query.
   *
   * Without that second scope nothing is widened, which is correct for scopes
   * that say nothing about archivedness (notebooks, tags, colors): those let
   * both `archived:true` and `archived:false` through as they are.
   */
  searchScope(
    query: string,
    scope: FilteredSelector<Note>,
    includingArchived?: FilteredSelector<Note>
  ) {
    return this.filtersOn(query, "archived") && includingArchived
      ? includingArchived
      : scope;
  }

  /**
   * The scope used when a caller does not bring one of its own. The caller
   * meant every note, so it gets `notes.all` — widened for a query that filters
   * on archivedness, exactly as a view would widen its own scope.
   */
  private defaultScope(query: string) {
    return this.searchScope(
      query,
      this.db.notes.all,
      this.db.notes.includingArchived
    );
  }

  notes(query: string, notes?: FilteredSelector<Note>): SearchResults<Note> {
    return this.toSearchResults(async (limit, sortOptions) => {
      const parsedQuery = transformQuery(query);
      const { content, title } = parsedQuery;
      const scope = notes || this.defaultScope(query);
      const filtered = await this.applyQueryFilters(scope, parsedQuery);

      const matches = await this.collectNoteMatches(
        query,
        filtered,
        sortOptions,
        limit
      );
      const hasText = !!content || !!title;
      if (hasText || parsedQuery.filters === 0)
        return matches.map((match) => match.id);

      // A query made up of nothing but filters (eg. `tag:work`) has no text
      // to match, so the filters themselves are the query.
      return (await filtered.items(undefined, sortOptions)).map(
        (item) => item.id
      );
    }, notes || this.defaultScope(query));
  }

  /**
   * Turns the `field:value` filters of a query into a filtered selector.
   *
   * The selector is cloned first: `where` mutates the selector in place and the
   * same selector is reused for every search.
   */
  private async applyQueryFilters(
    notes: FilteredSelector<Note>,
    query: ReturnType<typeof transformQuery>
  ): Promise<FilteredSelector<Note>> {
    const {
      tag,
      color,
      archived,
      favorite,
      locked,
      pinned,
      readonly,
      created_before,
      created_after,
      edited_after,
      edited_before,
      colored,
      tagged,
      in_notebook,
      filters
    } = query;

    if (filters === 0) return notes;

    // `tagged:false` means "related to no tag", which is expressed as
    // `not in (every tag id)`. Using an empty id set here would negate nothing
    // and quietly match every note.
    const tagIds =
      typeof tagged === "boolean"
        ? await this.db.tags.all.ids()
        : tag?.length
        ? await this.db.tags.all
            .where((eb) => eb("tags.title", "in", tag))
            .ids()
        : [];
    const colorIds =
      typeof colored === "boolean"
        ? await this.db.colors.all.ids()
        : color?.length
        ? await this.db.colors.all
            .where((eb) => eb("colors.title", "in", color))
            .ids()
        : [];
    const notebookIds =
      typeof in_notebook === "boolean" ? await this.db.notebooks.all.ids() : [];

    const defaultVault = await this.db.vaults.default();

    const filtered = notes.clone();
    return filtered.where((eb) => {
      const exprs = [];
      const tagsFilter = this.db.relations
        .from({ ids: tagIds, type: "tag" }, "note")
        .selector.filter.select("id");
      const colorsFilter = this.db.relations
        .from({ ids: colorIds, type: "color" }, "note")
        .selector.filter.select("id");

      if (typeof tagged === "boolean")
        exprs.push(eb("notes.id", tagged ? "in" : "not in", tagsFilter));
      // A tag the user named but that does not exist must match nothing.
      // Dropping the condition would silently return every note instead.
      else if (tag?.length) exprs.push(eb("notes.id", "in", tagsFilter));

      if (typeof colored === "boolean")
        exprs.push(eb("notes.id", colored ? "in" : "not in", colorsFilter));
      else if (color?.length) exprs.push(eb("notes.id", "in", colorsFilter));

      if (typeof in_notebook === "boolean")
        exprs.push(
          eb(
            "notes.id",
            in_notebook ? "in" : "not in",
            this.db.relations
              .from({ ids: notebookIds, type: "notebook" }, "note")
              .selector.filter.select("id")
          )
        );

      if (typeof locked === "boolean" && defaultVault) {
        const filter = this.db.relations
          .from(defaultVault, "note")
          .selector.filter.select("id");
        exprs.push(eb("notes.id", locked ? "in" : "not in", filter));
      }
      // Boolean columns are nullable: a flag that was never toggled is stored
      // as NULL rather than false, so `column == false` would exclude every
      // note that never had the flag set. `isFalse` matches NULL or 0.
      if (typeof archived === "boolean")
        exprs.push(
          archived
            ? eb("notes.archived", "==", true)
            : isFalse("notes.archived")(eb)
        );
      if (typeof favorite === "boolean")
        exprs.push(
          favorite
            ? eb("notes.favorite", "==", true)
            : isFalse("notes.favorite")(eb)
        );
      if (typeof pinned === "boolean")
        exprs.push(
          pinned ? eb("notes.pinned", "==", true) : isFalse("notes.pinned")(eb)
        );
      if (typeof readonly === "boolean")
        exprs.push(
          readonly
            ? eb("notes.readonly", "==", true)
            : isFalse("notes.readonly")(eb)
        );
      if (typeof created_after === "number")
        exprs.push(eb("notes.dateCreated", ">", created_after));
      if (typeof created_before === "number")
        exprs.push(eb("notes.dateCreated", "<", created_before));
      if (typeof edited_after === "number")
        exprs.push(eb("notes.dateEdited", ">", edited_after));
      if (typeof edited_before === "number")
        exprs.push(eb("notes.dateEdited", "<", edited_before));
      return eb.and(exprs);
    });
  }

  /**
   * Gathers every note matching `query` and ranks them best-match-first.
   *
   * Both `notes` and `notesWithHighlighting` are built on this, so the two can
   * never disagree about which notes match or in what order they are returned.
   */
  private async collectNoteMatches(
    query: string,
    filter: FilteredSelector<Note> | undefined,
    sortOptions?: SortOptions,
    limit?: number
  ): Promise<RankedMatch[]> {
    const excludedIds = this.db.trash.cache.notes;
    const { content, title } = transformQuery(query);

    // Terms too short for the trigram index are compiled into REGEXP
    // predicates inside the same query (see `compileExpression`), so they keep
    // their place in the boolean structure instead of being searched for
    // separately and merged afterwards.
    const ftsMatches: FtsMatch[] =
      (await this.ftsQueryBuilder(
        { content: content?.expression, title: title?.expression },
        excludedIds,
        filter
      )
        ?.select(["results.id as id", "results.type", "results.rank"])
        .$castTo<FtsMatch>()
        .execute()
        .catch((e) => {
          logger.error(e, `Error while searching`, { query });
          return [];
        })) || [];

    const matches = orderMatchesByRelevance(
      mergeSearchMatches(ftsMatches),
      sortOptions?.sortDirection
    );
    if (matches.length > 0 || (!content && !title)) return matches;

    // Nothing matched at all: fall back to tolerating typos in note titles so a
    // misspelled query still finds the note the user meant.
    const tokens = [
      ...(title?.tokens.andTokens ?? []),
      ...(title?.tokens.orTokens ?? []),
      ...(content?.tokens.andTokens ?? []),
      ...(content?.tokens.orTokens ?? [])
    ];
    return this.fuzzyNoteTitleMatches(tokens, filter, limit);
  }

  /**
   * Last-resort typo tolerance: matches the query against note *titles*, and
   * only ever runs when full-text search found nothing.
   */
  private async fuzzyNoteTitleMatches(
    tokens: string[],
    filter: FilteredSelector<Note> | undefined,
    limit?: number
  ): Promise<RankedMatch[]> {
    if (!tokens.length) return [];

    const db = this.db.sql() as unknown as Kysely<RawDatabaseSchema>;
    const excludedIds = this.db.trash.cache.notes;
    const candidates = await db
      .selectFrom("notes")
      .$if(!!filter, (eb) => eb.where("id", "in", filter!.filter.select("id")))
      .$if(excludedIds.length > 0, (eb) =>
        eb.where("id", "not in", excludedIds)
      )
      .where("deleted", "is not", true)
      .where("title", "is not", null)
      .select(["id", "title"])
      .$castTo<{ id: string; title: string }>()
      .execute();

    return fuzzyTitleMatches(
      tokens.join(" "),
      candidates,
      limit ?? MAX_FUZZY_RESULTS
    ).map(({ id, score }) => ({ id, types: [], score }));
  }

  async notesWithHighlighting(
    query: string,
    notes?: FilteredSelector<Note>,
    sortOptions?: SortOptions
  ): Promise<VirtualizedGrouping<HighlightedResult>> {
    const db = this.db.sql() as unknown as Kysely<RawDatabaseSchema>;
    const parsedQuery = transformQuery(query);
    const { content, title, filters } = parsedQuery;

    // The `field:value` filters are part of the query, not text to search for.
    const filtered = await this.applyQueryFilters(
      notes || this.defaultScope(query),
      parsedQuery
    );

    let matches = await this.collectNoteMatches(query, filtered, sortOptions);

    // Relevance is already the order produced by `collectNoteMatches`; every
    // other sort is applied over the same set of matches.
    if (sortOptions && sortOptions.sortBy !== "relevance") {
      const sortedNoteIds = await this.db.notes.exportable
        .fields(["notes.id"])
        .items(
          matches.map((match) => match.id),
          sortOptions
        );
      const matchesById = new Map(matches.map((match) => [match.id, match]));
      matches = sortedNoteIds.flatMap(({ id }) => {
        const match = matchesById.get(id);
        return match ? [match] : [];
      });
    }

    // "Queryless" must mean the query holds no text to search for. Keying it
    // off "no matches" instead would make a text+filter query that matches
    // nothing fall back to every note the filter selects.
    const isQueryless = !content && !title && filters > 0;
    if (isQueryless) {
      const ids = await filtered.items(undefined, sortOptions);
      for (const { id } of ids)
        matches.push({ id, types: ["title"], score: 0 });
    }

    const matchedIds = matches.map((match) => match.id);

    const titleTokens = transformTokens(title?.tokens);
    const contentTokens = transformTokens(content?.tokens);

    return new VirtualizedGrouping<HighlightedResult>(
      matches.length,
      20,
      async () => matchedIds,
      async (start, end) => {
        const chunk = matches.slice(start, end);
        const titleMatches = chunk
          .filter((c) => c.types.includes("title"))
          .map((c) => c.id);
        const contentMatches = chunk
          .filter((c) => c.types.includes("content"))
          .map((c) => c.id);
        const results: HighlightedResult[] = chunk.map((c) => ({
          id: c.id,
          title: [],
          type: "searchResult",
          content: [],
          rank: 0,
          dateCreated: 0,
          dateModified: 0
        }));
        // Fuzzy (typo) matches have no matching source of their own, so there is
        // nothing to highlight in them.
        const hasMatchSource = new Map(
          chunk.map((match) => [match.id, match.types.length > 0])
        );

        const titles =
          titleMatches.length > 0 && !isQueryless
            ? await db
                .selectFrom("notes")
                .where("id", "in", titleMatches)
                .select(["id", "title"])
                .execute()
            : [];

        for (const title of titles) {
          const { text: highlighted } = highlightQueries(
            title.title || "",
            titleTokens.allTokens
          );
          const result = results.find((c) => c.id === title.id);
          if (!result) continue;
          result.title = splitHighlightedMatch(highlighted).flatMap((m) => m);
        }

        const htmls =
          contentMatches.length > 0 && !isQueryless
            ? await db
                .selectFrom("content")
                .where("noteId", "in", contentMatches)
                .select(["data", "noteId as id"])
                .$castTo<{ data: string; id: string }>()
                .execute()
            : [];

        for (const html of htmls) {
          const result = results.find((r) => r.id === html.id);
          if (!result) continue;

          const highlighted = highlightHtmlContent(
            html.data,
            contentTokens.allTokens
          );

          result.content = extractMatchingBlocks(
            highlighted,
            MATCH_TAG_NAME
          ).flatMap((block) => {
            return splitHighlightedMatch(block);
          });
          if (result.content.length === 0) continue;
          result.rawContent = highlighted;
        }

        const resultsWithMissingTitle = results
          .filter((r) => {
            if (r.title.length) return false;
            if (isQueryless) return true;
            // A typo match has no highlighted region to show, so it must still
            // get its plain title or it would render as an empty row.
            return r.content.length > 0 || hasMatchSource.get(r.id) === false;
          })
          .map((r) => r.id);

        if (resultsWithMissingTitle.length > 0) {
          const titles = await db
            .selectFrom("notes")
            .where("id", "in", resultsWithMissingTitle)
            .select(["id", "title"])
            .execute();
          for (const title of titles) {
            const result = results.find((r) => r.id === title.id);
            if (!result || !title.title) continue;
            result.title = stringToMatch(title.title);
          }
        }

        for (const result of results) {
          result.content.sort(
            (a, b) =>
              getMatchScore(b, contentTokens.allTokens) -
              getMatchScore(a, contentTokens.allTokens)
          );
        }

        return {
          ids: results.map((c) => c.id),
          items: results
        };
      },
      () =>
        new Map([
          [
            0,
            {
              index: 0,
              group: {
                id: "0",
                title: "",
                type: "header"
              }
            }
          ]
        ])
    );
  }

  private ftsQueryBuilder(
    queries: {
      title?: QueryExpression;
      content?: QueryExpression;
    },
    excludedIds: string[] = [],
    filter?: FilteredSelector<Note>
  ) {
    if (!queries.content && !queries.title) return;

    const db = this.db.sql() as unknown as Kysely<RawDatabaseSchema>;

    function buildTitleQuery(
      eb:
        | Kysely<RawDatabaseSchema>
        | ExpressionBuilder<RawDatabaseSchema, never>,
      expression: QueryExpression
    ) {
      if (hasShortTerms(expression))
        return eb
          .selectFrom("notes")
          .$if(!!filter, (eb) =>
            eb.where("id", "in", filter!.filter.select("id"))
          )
          .$if(excludedIds.length > 0, (eb) =>
            eb.where("id", "not in", excludedIds)
          )
          .where("title", "is not", null)
          .where("deleted", "is not", true)
          .where((eb) =>
            compileExpression(
              eb,
              expression,
              (query) =>
                eb(
                  "notes.id",
                  "in",
                  eb
                    .selectFrom("notes_fts")
                    .where("title", "match", query)
                    .select("id")
                ),
              (regex) => eb("notes.title", "regexp", sql<string>`${regex}`)
            )
          )
          .select([
            "id",
            sql<number>`0`.as("rank"),
            sql<string>`'title'`.as("type")
          ])
          .$castTo<FtsMatch>();

      return eb
        .selectFrom("notes_fts")
        .$if(!!filter, (eb) =>
          eb.where("id", "in", filter!.filter.select("id"))
        )
        .$if(excludedIds.length > 0, (eb) =>
          eb.where("id", "not in", excludedIds)
        )
        .where("title", "match", serializeExpression(expression))
        .where("rank", "=", sql<number>`'bm25(1.0, 10.0)'`)
        .select(["id", "rank", sql<string>`'title'`.as("type")])
        .$castTo<FtsMatch>();
    }

    function buildContentQuery(
      eb:
        | Kysely<RawDatabaseSchema>
        | ExpressionBuilder<RawDatabaseSchema, never>,
      expression: QueryExpression
    ) {
      if (hasShortTerms(expression))
        return eb
          .selectFrom("content")
          .$if(!!filter, (eb) =>
            eb.where("noteId", "in", filter!.filter.select("id"))
          )
          .$if(excludedIds.length > 0, (eb) =>
            eb.where("noteId", "not in", excludedIds)
          )
          .where("noteId", "is not", null)
          .where("data", "is not", null)
          .where("deleted", "is not", true)
          .where("locked", "is not", true)
          .where((eb) =>
            compileExpression(
              eb,
              expression,
              (query) =>
                eb(
                  "content.noteId",
                  "in",
                  eb
                    .selectFrom("content_fts")
                    .where("data", "match", query)
                    .select("noteId")
                ),
              (regex) => eb("content.data", "regexp", sql<string>`${regex}`)
            )
          )
          .select([
            "noteId as id",
            sql<number>`0`.as("rank"),
            sql<string>`'content'`.as("type")
          ])
          .$castTo<FtsMatch>();

      return eb
        .selectFrom("content_fts")
        .$if(!!filter, (eb) =>
          eb.where("noteId", "in", filter!.filter.select("id"))
        )
        .$if(excludedIds.length > 0, (eb) =>
          eb.where("noteId", "not in", excludedIds)
        )
        .where("data", "match", serializeExpression(expression))
        .where("rank", "=", sql<number>`'bm25(1.0, 1.0, 10.0)'`)
        .select(["noteId as id", "rank", sql<string>`'content'`.as("type")])
        .$castTo<FtsMatch>();
    }

    if (queries.content && queries.title)
      return db.selectFrom((eb) =>
        buildTitleQuery(eb, queries.title!)
          .unionAll((eb) => buildContentQuery(eb, queries.content!))
          .as("results")
      );
    else if (queries.content)
      return db.selectFrom((eb) =>
        buildContentQuery(eb, queries.content!).as("results")
      );
    else if (queries.title)
      return db.selectFrom((eb) =>
        buildTitleQuery(eb, queries.title!).as("results")
      );
  }

  notebooks(query: string) {
    const fields: FuzzySearchField<Notebook>[] = [
      { name: "id", column: "notebooks.id", weight: -100, ignore: true },
      { name: "title", column: "notebooks.title", weight: 10 },
      {
        name: "description",
        column: "notebooks.description"
      }
    ];
    return this.search(this.db.notebooks.all, query, fields);
  }

  tags(query: string) {
    return this.search(this.db.tags.all, query, [
      { name: "id", column: "tags.id", weight: -100, ignore: true },
      { name: "title", column: "tags.title" }
    ]);
  }

  reminders(query: string) {
    const fields: FuzzySearchField<Reminder>[] = [
      { name: "id", column: "reminders.id", weight: -100, ignore: true },
      { name: "title", column: "reminders.title", weight: 10 },
      {
        name: "description",
        column: "reminders.description"
      }
    ];
    return this.search(this.db.reminders.all, query, fields);
  }

  trash(query: string): SearchResults<TrashItem> {
    return {
      sorted: async (sortOptions?: SortOptions) => {
        const { ids, items } = await this.filterTrash(
          query,
          undefined,
          sortOptions
        );
        return new VirtualizedGrouping<TrashItem>(
          ids.length,
          this.db.options.batchSize,
          () => Promise.resolve(ids),
          async (start, end) => {
            return {
              ids: ids.slice(start, end),
              items: items.slice(start, end)
            };
          }
        );
      },
      items: async (limit, sortOptions?: SortOptions) => {
        const { items } = await this.filterTrash(query, limit, sortOptions);
        return items;
      },
      ids: () => this.filterTrash(query).then(({ ids }) => ids)
    };
  }

  attachments(query: string) {
    return this.search(this.db.attachments.all, query, [
      { name: "id", column: "attachments.id", weight: -100 },
      { name: "filename", column: "attachments.filename", weight: 5 },
      { name: "mimeType", column: "attachments.mimeType" },
      { name: "hash", column: "attachments.hash" }
    ]);
  }

  private search<T extends Item>(
    selector: FilteredSelector<T>,
    query: string,
    fields: FuzzySearchField<T>[]
  ) {
    return this.toSearchResults(async (limit, sortOptions) => {
      const results = await this.filter(selector, query, fields, {
        sortOptions,
        limit
      });
      return results.map((item) => item.id);
    }, selector);
  }

  private async filter<T extends Item>(
    selector: FilteredSelector<T>,
    query: string,
    fields: readonly FuzzySearchField<T>[],
    options: {
      limit?: number;
      sortOptions?: SortOptions;
      prefix?: string;
      suffix?: string;
    } = {}
  ) {
    const columns = fields.map((f) => f.column);
    const items = await selector.fields(columns).items();
    selector.fields([]);
    return fuzzy(
      query,
      items,
      (item) => item.id,
      Object.fromEntries(
        fields.filter((f) => !f.ignore).map((f) => [f.name, f.weight || 1])
      ) as Record<keyof T, number>,
      options
    );
  }

  private toSearchResults<T extends Item>(
    ids: (limit?: number, sortOptions?: SortOptions) => Promise<string[]>,
    selector: FilteredSelector<T>
  ): SearchResults<T> {
    return {
      sorted: async (sortOptions) =>
        this.toVirtualizedGrouping(
          await ids(undefined, sortOptions),
          selector,
          sortOptions
        ),
      items: async (limit, sortOptions) =>
        this.toItems(await ids(limit, sortOptions), selector, sortOptions),
      ids
    };
  }

  private async filterTrash(
    query: string,
    limit?: number,
    sortOptions?: SortOptions
  ) {
    const items = await this.db.trash.all();

    const results: Map<string, { rank: number; item: TrashItem }> = new Map();
    for (const item of items) {
      if (limit !== undefined && results.size === limit) break;

      const result = match(query, item.title);
      if (result.match) {
        results.set(item.id, { rank: result.score, item });
      }
    }
    const sorted = Array.from(results.entries());

    if (!sortOptions || sortOptions.sortBy === "relevance")
      sorted.sort(
        sortOptions?.sortDirection === "desc"
          ? (a, b) => a[1].rank - b[1].rank
          : (a, b) => b[1].rank - a[1].rank
      );
    else {
      const selector = getSortSelectors(sortOptions)[sortOptions.sortDirection];
      sorted.sort((a, b) => selector(a[1].item, b[1].item));
    }
    return {
      ids: sorted.map((a) => a[0]),
      items: sorted.map((a) => a[1].item)
    };
  }

  private toVirtualizedGrouping<T extends Item>(
    ids: string[],
    selector: FilteredSelector<T>,
    sortOptions?: SortOptions
  ) {
    if (sortOptions?.sortBy === "relevance") sortOptions = undefined;
    return new VirtualizedGrouping<T>(
      ids.length,
      this.db.options.batchSize,
      () => Promise.resolve(ids),
      async (start, end) => {
        const items = await selector.items(ids.slice(start, end), sortOptions);
        return {
          ids: items.map((i) => i.id),
          items
        };
      },
      (items) => groupArray(items, () => `${items.length} results`)
    );
  }

  private toItems<T extends Item>(
    ids: string[],
    selector: FilteredSelector<T>,
    sortOptions?: SortOptions
  ) {
    if (!ids.length) return [];
    if (sortOptions?.sortBy === "relevance") sortOptions = undefined;
    return selector.items(ids, sortOptions);
  }

  async rebuild() {
    const db = this.db.sql() as unknown as Kysely<RawDatabaseSchema>;
    await rebuildSearchIndex(db);
  }
}

function highlightQueries(
  text: string,
  queries: string[]
): { text: string; hasMatches: boolean } {
  if (!text || !queries.length) return { text, hasMatches: false };

  const patterns = queries
    .filter((q) => q.length > 0)
    .map((q) => q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  if (patterns.length === 0) return { text, hasMatches: false };

  try {
    const regex = new RegExp(patterns.join("|"), "gi");
    const normalizedText = removeDiacritics(text);
    const { result, hasMatches } = highlightRegexMatches(
      text,
      normalizedText,
      regex,
      0
    );
    return { text: result, hasMatches };
  } catch (error) {
    return { text, hasMatches: false };
  }
}

export function splitHighlightedMatch(text: string): Match[][] {
  const parts = text.split(MATCH_TAG_REGEX);
  const allMatches: Match[][] = [];
  let matches: Match[] = [];
  let totalLength = 0;

  for (let i = 0; i < parts.length - 1; i += 3) {
    const prefix = parts[i];
    const matchId = parts[i + 1];
    const match = parts[i + 2];
    let suffix = parts[i + 3];
    const matchLength = prefix.length + match.length + (suffix?.length || 0);

    if (totalLength > 120 && matches.length > 0) {
      matches[matches.length - 1].suffix += "...";
      allMatches.push(matches);
      matches = [];
      totalLength = 0;
    }

    if (suffix) {
      suffix = suffix.replace(/\s{2,}/gm, " ");
      const [_suffix, remaining] = splitToNearestWord(
        suffix,
        Math.max(suffix.length / 2, 60)
      );
      parts[i + 3] = remaining;
      suffix = _suffix;
    }

    matches.push({
      match: match,
      prefix: prefix.replace(/\s{2,}/gm, " ").trimStart(),
      suffix: suffix || "",
      id: matchId || undefined
    });

    totalLength += matchLength;
  }

  if (matches.length > 0) {
    matches[matches.length - 1].suffix += parts[parts.length - 1];
    allMatches.push(matches);
  }

  for (const matches of allMatches) {
    const totalLength = matches.reduce(
      (length, curr) =>
        length + curr.match.length + curr.prefix.length + curr.suffix.length,
      0
    );
    if (totalLength > 200) {
      const start = matches[0];
      const end = matches[matches.length - 1];

      const centered = centerMatch(
        start.prefix,
        end.suffix,
        totalLength - (start.prefix.length + end.suffix.length),
        {
          maxLength: 200
        }
      );

      start.prefix = centered.prefix || " ";
      end.suffix = centered.suffix || " ";
    }
  }
  return allMatches;
}

function splitToNearestWord(text: string, maxLength: number): [string, string] {
  if (text.length <= maxLength) return [text, ""];

  // Find the last space before maxLength
  let splitIndex = text.lastIndexOf(" ", maxLength);

  // If no space found, force split at maxLength
  if (splitIndex === -1) {
    splitIndex = maxLength;
  }

  const firstPart = text.substring(0, splitIndex);
  const remainingText = text.substring(splitIndex);

  return [firstPart, remainingText];
}

interface CenterOptions {
  maxLength?: number; // Maximum total length of output
  minContext?: number; // Minimum context on each side
  ellipsis?: string; // String to use for truncation
  preferLeft?: boolean; // Prefer more context on left when odd length
}

function centerMatch(
  prefix: string,
  suffix: string,
  matchLength: number,
  options: CenterOptions = {}
): { prefix?: string; suffix?: string } {
  const {
    maxLength = 120,
    minContext = 20,
    ellipsis = "...",
    preferLeft = true
  } = options;

  // Handle edge cases
  if (!prefix && !suffix) return {};
  if (matchLength >= maxLength) return {};

  // Calculate available space for context
  const availableSpace = maxLength - matchLength;

  // Calculate initial context lengths
  let leftLength = Math.floor(availableSpace / 2);
  let rightLength = availableSpace - leftLength;

  // Adjust if we prefer left context
  if (preferLeft && availableSpace % 2 !== 0) {
    leftLength++;
    rightLength--;
  }

  // Ensure minimum context if possible
  if (leftLength < minContext && prefix.length > leftLength) {
    const diff = Math.min(rightLength - minContext, minContext - leftLength);
    if (diff > 0) {
      leftLength += diff;
      rightLength -= diff;
    }
  } else if (rightLength < minContext && suffix.length > rightLength) {
    const diff = Math.min(leftLength - minContext, minContext - rightLength);
    if (diff > 0) {
      rightLength += diff;
      leftLength -= diff;
    }
  }

  // Build result
  const left =
    prefix.length > leftLength ? ellipsis + prefix.slice(-leftLength) : prefix;
  const right =
    suffix.length > rightLength
      ? suffix.slice(0, rightLength) + ellipsis
      : suffix;

  return { prefix: left, suffix: right };
}

function stringToMatch(str: string): Match[] {
  return [
    {
      prefix: str,
      match: "",
      suffix: "",
      id: undefined
    }
  ];
}
function highlightHtmlContent(html: string, queries: string[]): string {
  if (!html || !queries.length) return html;

  // Filter and escape regex special chars (tokens are already diacritics-normalized)
  const patterns = queries
    .filter((q) => q && q.length > 0)
    .map((q) => q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  if (!patterns.length) return html;

  // Create single regex for all patterns
  const searchRegex = new RegExp(`(${patterns.join("|")})`, "gi");

  let result = "";
  let matchIdCounter = 0;

  // Stack to track elements and their buffered content
  interface ElementInfo {
    name: string;
    attributes: Record<string, string>;
    hasMatch: boolean;
    buffer: string;
  }
  const elementStack: ElementInfo[] = [];

  // Create parser instance
  const parser = new Parser(
    {
      ontext(text) {
        const normalizedText = removeDiacritics(text);
        // text is decoded by the parser so it must be escaped again
        // otherwise escaped text (e.g. &lt;) would turn into markup
        const highlighted = highlightRegexMatches(
          text,
          normalizedText,
          searchRegex,
          matchIdCounter,
          escapeText
        );
        matchIdCounter = highlighted.nextId;

        if (highlighted.hasMatches) {
          // Mark all ancestor elements as containing a match
          elementStack.forEach((el) => (el.hasMatch = true));
        }

        // Add text to current element's buffer or main result
        if (elementStack.length > 0) {
          elementStack[elementStack.length - 1].buffer += highlighted.result;
        } else {
          result += highlighted.result;
        }
      },
      onopentag(name, attributes) {
        // Create new element info
        elementStack.push({
          name,
          attributes: { ...attributes },
          hasMatch: false,
          buffer: ""
        });
      },
      onclosetag(_name) {
        const element = elementStack.pop();
        if (!element) return;

        let html = `<${element.name}`;

        // Process attributes based on match status
        for (const [key, value] of Object.entries(element.attributes)) {
          // auto expand outline list item if it has matches
          if (
            element.name === "li" &&
            key === "data-collapsed" &&
            element.hasMatch
          ) {
            continue;
          }

          // auto expand callout if it has matches
          if (
            element.name === "div" &&
            key === "class" &&
            value?.includes("callout") &&
            element.hasMatch
          ) {
            html += ` ${key}="callout"`;
            continue;
          }

          html += ` ${key}="${escapeAttribute(value)}"`;
        }

        html += `>${element.buffer}</${element.name}>`;

        // Add to parent's buffer or main result
        if (elementStack.length > 0) {
          elementStack[elementStack.length - 1].buffer += html;
        } else {
          result += html;
        }
      },
      onprocessinginstruction(_name, data) {
        if (elementStack.length > 0) {
          elementStack[elementStack.length - 1].buffer += `<${data}>`;
        } else {
          result += `<${data}>`;
        }
      }
    },
    {
      decodeEntities: true,
      xmlMode: false
    }
  );

  // Parse the HTML
  parser.write(html);
  parser.end();

  return result;
}

interface MatchScoreOptions {
  lengthMultiplier: number; // Weight for match length
  positionPenalty: number; // Penalty for matches further down
  consecutiveBonus: number; // Bonus for different consecutive token matches
  repetitionPenalty: number; // Penalty for same token repeated consecutively
  uniqueTokenBonus: number; // Large bonus for each unique token matched
  completeWordBonus: number; // Bonus for complete word matches
}

const DEFAULT_SCORE_OPTIONS: MatchScoreOptions = {
  lengthMultiplier: 1.5, // Favor longer matches
  positionPenalty: 0.05, // Small penalty for each position down
  consecutiveBonus: 2.0, // Bonus for consecutive different tokens
  repetitionPenalty: 0.5, // Significant penalty for repetition
  uniqueTokenBonus: 10.0, // Large bonus for each unique token
  completeWordBonus: 5.0 // Significant bonus for complete word matches
};

function isCompleteWord(match: Match): boolean {
  const prefixEndsWithSpace = /\s$/.test(match.prefix) || match.prefix === "";
  const suffixStartsWithSpace = /^\s/.test(match.suffix) || match.suffix === "";
  return prefixEndsWithSpace && suffixStartsWithSpace;
}

function getMatchScore(
  matches: Match[],
  tokens: string[],
  options: MatchScoreOptions = DEFAULT_SCORE_OPTIONS
): number {
  let score = 0;
  let lastMatchText = "";
  let repetitionCount = 0;
  const uniqueTokens = new Set<string>();

  matches.forEach((match, index) => {
    const matchText = match.match.toLowerCase();
    let matchScore = 0;

    // Get matching tokens for this match
    const matchingTokens = tokens.filter((token) =>
      matchText.includes(token.toLowerCase())
    );

    // Add to unique tokens set
    matchingTokens.forEach((token) => {
      uniqueTokens.add(token.toLowerCase());
    });

    // Base score from match length
    matchScore += match.match.length * options.lengthMultiplier;

    // Check if it's a complete word only once per match
    if (isCompleteWord(match)) {
      matchScore += options.completeWordBonus;
    }

    // Position penalty
    matchScore *= 1 - index * options.positionPenalty;

    // Handle consecutive matches and repetition
    if (index > 0) {
      if (matchText === lastMatchText) {
        repetitionCount++;
        matchScore *= Math.pow(options.repetitionPenalty, repetitionCount);
      } else {
        matchScore *= options.consecutiveBonus;
        repetitionCount = 0;
      }
    }

    lastMatchText = matchText;
    score += matchScore;
  });

  // Add unique token bonus once at the end
  score += uniqueTokens.size * options.uniqueTokenBonus;

  return score;
}

/**
 * Compiles a query expression into a SQL predicate.
 *
 * A term of three or more characters is answered by the FTS index. A shorter
 * one cannot be (the trigram tokenizer needs three), so it becomes a REGEXP
 * predicate instead. Because both are built as expressions here, a query that
 * mixes the two keeps its AND/OR/NOT structure.
 */
function compileExpression<DB, TB extends keyof DB>(
  eb: ExpressionBuilder<DB, TB>,
  expression: QueryExpression,
  match: (query: string) => Expression<SqlBool>,
  regex: (pattern: string) => Expression<SqlBool>
): Expression<SqlBool> {
  if (!hasShortTerms(expression)) return match(serializeExpression(expression));
  if (expression.type === "term")
    return regex(expression.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  const left = compileExpression(eb, expression.left, match, regex);
  const right = compileExpression(eb, expression.right, match, regex);
  switch (expression.type) {
    case "AND":
      return eb.and([left, right]);
    case "OR":
      return eb.or([left, right]);
    case "NOT":
      return eb.and([left, eb.not(right)]);
  }
}

// tokens are escaped as FTS5 strings (e.g. `"hello` becomes `"""hello"`)
function unquoteToken(token: string) {
  if (token.length < 2 || !token.startsWith('"') || !token.endsWith('"'))
    return token;
  return token.slice(1, -1).replace(/""/g, '"');
}

function transformTokens(tokens: QueryTokens | undefined) {
  if (!tokens)
    return {
      andTokens: [],
      orTokens: [],
      notTokens: [],
      allTokens: []
    };

  const andTokens = tokens.andTokens.map((t) =>
    removeDiacritics(unquoteToken(t).toLowerCase())
  );
  const orTokens = tokens.orTokens.map((t) =>
    removeDiacritics(unquoteToken(t).toLowerCase())
  );
  const notTokens = tokens.notTokens.map((t) =>
    removeDiacritics(unquoteToken(t).toLowerCase())
  );
  return {
    andTokens,
    orTokens,
    notTokens,
    allTokens: [...andTokens, ...orTokens]
  };
}

function createSearchResultTag(content: string, id: string) {
  return `<${MATCH_TAG_NAME} id="${id}">${content}</${MATCH_TAG_NAME}>`;
}

function highlightRegexMatches(
  text: string,
  normalizedText: string,
  regex: RegExp,
  startId: number,
  encode: (text: string) => string = (text) => text
): { result: string; hasMatches: boolean; nextId: number } {
  let matchIdCounter = startId;
  let hasMatches = false;
  let result = "";
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(normalizedText)) !== null) {
    hasMatches = true;
    result += encode(text.slice(lastIndex, m.index));
    result += createSearchResultTag(
      encode(text.slice(m.index, m.index + m[0].length)),
      `match-${++matchIdCounter}`
    );
    lastIndex = m.index + m[0].length;
  }

  result += encode(text.slice(lastIndex));
  return { result, hasMatches, nextId: matchIdCounter };
}
