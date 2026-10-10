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

import {
  RankedMatch,
  boundedDamerauLevenshtein,
  fuzzyTitleMatches,
  maxEditDistance,
  mergeSearchMatches,
  orderMatchesByRelevance,
  removeDiacritics,
  tokenize
} from "../search-ranking.js";
import { describe, expect, test } from "vitest";

describe("search-ranking", () => {
  describe("mergeSearchMatches", () => {
    test("returns every source's notes ordered best-first", () => {
      const matches = mergeSearchMatches(
        [
          { id: "both", type: "title", rank: -1 },
          { id: "both", type: "content", rank: -1 },
          { id: "titleOnly", type: "title", rank: -1 },
          { id: "contentOnly", type: "content", rank: -1 }
        ],
        [{ id: "regexOnly", type: "content" }]
      );

      expect(matches.map((m) => m.id)).toStrictEqual([
        "both",
        "titleOnly",
        "contentOnly",
        "regexOnly"
      ]);
      for (const match of matches) expect(match.score).toBeGreaterThan(0);
    });

    test("a title hit outranks a content hit of equal quality", () => {
      const matches = mergeSearchMatches([
        { id: "content", type: "content", rank: -1 },
        { id: "title", type: "title", rank: -1 }
      ]);
      expect(matches.map((m) => m.id)).toStrictEqual(["title", "content"]);
    });

    test("a full-text hit always outranks a regex-only hit", () => {
      // Regression: regex hits used to be scored as a flat +1 while bm25 scores
      // are around -1e-6, so a regex-only match sorted above a real FTS match.
      const matches = mergeSearchMatches(
        [{ id: "fts", type: "content", rank: -2.5 }],
        [{ id: "regex", type: "content" }]
      );
      expect(matches.map((m) => m.id)).toStrictEqual(["fts", "regex"]);
    });

    test("normalizes each FTS table against its own best hit", () => {
      // The two FTS tables are weighted independently, so their raw bm25
      // magnitudes are not comparable: here content scores are 100x larger than
      // title scores, yet the title match is still the more relevant one.
      const matches = mergeSearchMatches([
        { id: "title", type: "title", rank: -0.000001 },
        { id: "content", type: "content", rank: -100 }
      ]);
      expect(matches.map((m) => m.id)).toStrictEqual(["title", "content"]);
    });

    test("records every source that matched a note", () => {
      const [match] = mergeSearchMatches(
        [{ id: "note", type: "title", rank: -1 }],
        [{ id: "note", type: "content" }]
      );
      expect(match.types).toStrictEqual(["title", "content"]);
    });

    test("does not duplicate a type matched by the same source twice", () => {
      const [match] = mergeSearchMatches([
        { id: "note", type: "content", rank: -1 },
        { id: "note", type: "content", rank: -2 }
      ]);
      expect(match.types).toStrictEqual(["content"]);
    });

    test("keeps scan order for equally relevant notes", () => {
      const matches = mergeSearchMatches([
        { id: "first", type: "title", rank: -1 },
        { id: "second", type: "title", rank: -1 }
      ]);
      expect(matches.map((m) => m.id)).toStrictEqual(["first", "second"]);
    });

    test("handles an empty search", () => {
      expect(mergeSearchMatches()).toStrictEqual([]);
      expect(mergeSearchMatches([], [])).toStrictEqual([]);
    });
  });

  describe("orderMatchesByRelevance", () => {
    const matches: RankedMatch[] = [
      { id: "best", types: [], score: 3 },
      { id: "middle", types: [], score: 2 },
      { id: "worst", types: [], score: 1 }
    ];

    test("defaults to most relevant first", () => {
      expect(orderMatchesByRelevance(matches).map((m) => m.id)).toStrictEqual([
        "best",
        "middle",
        "worst"
      ]);
    });

    test("desc means most relevant first", () => {
      expect(
        orderMatchesByRelevance(matches, "desc").map((m) => m.id)
      ).toStrictEqual(["best", "middle", "worst"]);
    });

    test("asc means least relevant first", () => {
      expect(
        orderMatchesByRelevance(matches, "asc").map((m) => m.id)
      ).toStrictEqual(["worst", "middle", "best"]);
    });

    test("does not mutate the input", () => {
      const input = [...matches];
      orderMatchesByRelevance(input, "asc");
      expect(input.map((m) => m.id)).toStrictEqual(["best", "middle", "worst"]);
    });
  });

  describe("boundedDamerauLevenshtein", () => {
    test("identical tokens have no distance", () => {
      expect(boundedDamerauLevenshtein("hello", "hello", 3)).toBe(0);
    });

    test("counts insertions, deletions and substitutions", () => {
      expect(boundedDamerauLevenshtein("hllo", "hello", 3)).toBe(1);
      expect(boundedDamerauLevenshtein("helllo", "hello", 3)).toBe(1);
      expect(boundedDamerauLevenshtein("hello", "hallo", 3)).toBe(1);
      expect(boundedDamerauLevenshtein("kitten", "sitting", 3)).toBe(3);
    });

    test("counts an adjacent transposition as a single edit", () => {
      expect(boundedDamerauLevenshtein("recieve", "receive", 3)).toBe(1);
      expect(boundedDamerauLevenshtein("wrold", "world", 3)).toBe(1);
    });

    test("gives up as soon as the budget is exceeded", () => {
      const result = boundedDamerauLevenshtein("abcdef", "zzzzzz", 2);
      expect(result).toBeGreaterThan(2);
    });

    test("handles empty tokens", () => {
      expect(boundedDamerauLevenshtein("", "abc", 3)).toBe(3);
      expect(boundedDamerauLevenshtein("abc", "", 3)).toBe(3);
    });
  });

  describe("maxEditDistance", () => {
    test("scales with token length", () => {
      expect(maxEditDistance(3)).toBe(1);
      expect(maxEditDistance(4)).toBe(1);
      expect(maxEditDistance(5)).toBe(2);
      expect(maxEditDistance(8)).toBe(2);
      expect(maxEditDistance(9)).toBe(3);
    });
  });

  describe("fuzzyTitleMatches", () => {
    const items = [
      { id: "hello-world", title: "hello world" },
      { id: "hello-hello", title: "hello hello" },
      { id: "unrelated", title: "shopping list" },
      { id: "untitled", title: null }
    ];

    test("finds a note whose title is a misspelling of the query", () => {
      expect(fuzzyTitleMatches("hllo", items)).toStrictEqual([
        { id: "hello-world", score: 0.8 },
        { id: "hello-hello", score: 0.8 }
      ]);
    });

    test("tolerates transposed characters", () => {
      const [match] = fuzzyTitleMatches("wrold", items);
      expect(match.id).toBe("hello-world");
      expect(match.score).toBeCloseTo(0.8, 5);
    });

    test("ignores diacritics", () => {
      const [match] = fuzzyTitleMatches("hllo", [
        { id: "accented", title: "héllo wörld" }
      ]);
      expect(match.id).toBe("accented");
    });

    test("requires every query token to match", () => {
      expect(fuzzyTitleMatches("hello wrold", items)).toHaveLength(1);
      expect(fuzzyTitleMatches("hello shopping", items)).toStrictEqual([]);
    });

    test("rejects unrelated queries", () => {
      expect(fuzzyTitleMatches("zzzqqq", items)).toStrictEqual([]);
      expect(fuzzyTitleMatches("xylophone demonstration", items)).toStrictEqual(
        []
      );
    });

    test("does not fuzzily match tokens that are too short", () => {
      expect(fuzzyTitleMatches("he", items)).toStrictEqual([]);
      expect(fuzzyTitleMatches("", items)).toStrictEqual([]);
    });

    test("skips notes without a title", () => {
      expect(fuzzyTitleMatches("untitled", items)).toStrictEqual([]);
    });

    test("respects the result limit", () => {
      expect(fuzzyTitleMatches("hllo", items, 1)).toHaveLength(1);
      expect(fuzzyTitleMatches("hllo", items, 0)).toStrictEqual([]);
    });
  });

  describe("tokenize", () => {
    test("splits, lowercases and strips diacritics", () => {
      expect(tokenize("Hello, World! café — 42")).toStrictEqual([
        "hello",
        "world",
        "cafe",
        "42"
      ]);
    });

    test("returns nothing for punctuation only text", () => {
      expect(tokenize("!?,;")).toStrictEqual([]);
    });
  });

  describe("removeDiacritics", () => {
    test("strips combining marks", () => {
      expect(removeDiacritics("café")).toBe("cafe");
      expect(removeDiacritics("à la maison")).toBe("a la maison");
      expect(removeDiacritics("plain")).toBe("plain");
    });
  });
});
