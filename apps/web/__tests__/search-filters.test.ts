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
  addQueryFilter,
  clearQueryFilters,
  formatQueryFilter,
  getFilterField,
  getQueryFilterFields,
  getQueryFilterValues,
  removeQueryFilter,
  splitQueryTokens
} from "../src/utils/search-filters";
import { describe, it, expect } from "vitest";

describe("search filters", () => {
  describe("getFilterField", () => {
    it("recognizes a supported field", () => {
      expect(getFilterField("tag:daily")).toBe("tag");
      expect(getFilterField("pinned:true")).toBe("pinned");
      expect(getFilterField("in_notebook:true")).toBe("in_notebook");
    });

    it("is case insensitive", () => {
      expect(getFilterField("Tag:daily")).toBe("tag");
    });

    it("ignores free text and unknown fields", () => {
      expect(getFilterField("daily")).toBeUndefined();
      expect(getFilterField("note: something")).toBeUndefined();
      expect(getFilterField(":leading")).toBeUndefined();
    });

    it("keeps a colon that belongs to the value", () => {
      expect(getFilterField("tag:12:30")).toBe("tag");
    });
  });

  describe("splitQueryTokens", () => {
    it("splits on spaces", () => {
      expect(splitQueryTokens("hello tag:daily")).toStrictEqual([
        "hello",
        "tag:daily"
      ]);
    });

    it("keeps a quoted value together", () => {
      expect(splitQueryTokens('tag:"my tag" other')).toStrictEqual([
        'tag:"my tag"',
        "other"
      ]);
    });

    it("collapses repeated spaces", () => {
      expect(splitQueryTokens("  a   b ")).toStrictEqual(["a", "b"]);
    });
  });

  describe("getQueryFilterFields / getQueryFilterValues", () => {
    it("reports the fields in use", () => {
      const fields = getQueryFilterFields("hello tag:daily pinned:true");
      expect([...fields].sort()).toStrictEqual(["pinned", "tag"]);
    });

    it("reports values without quotes", () => {
      expect(getQueryFilterValues('tag:"my tag"', "tag")).toStrictEqual([
        "my tag"
      ]);
      expect(getQueryFilterValues("tag:daily tag:work", "tag")).toStrictEqual([
        "daily",
        "work"
      ]);
      expect(getQueryFilterValues("pinned:true", "tag")).toStrictEqual([]);
    });
  });

  describe("formatQueryFilter", () => {
    it("leaves simple values unquoted", () => {
      expect(formatQueryFilter("tag", "daily")).toBe("tag:daily");
    });

    it("quotes values containing whitespace", () => {
      expect(formatQueryFilter("tag", "my tag")).toBe('tag:"my tag"');
    });

    it("leaves dates unquoted so they still parse", () => {
      expect(formatQueryFilter("created_after", "2024-01-01")).toBe(
        "created_after:2024-01-01"
      );
    });
  });

  describe("addQueryFilter", () => {
    it("adds to an empty query", () => {
      expect(addQueryFilter("", "tag", "daily")).toBe("tag:daily");
    });

    it("keeps the free text", () => {
      expect(addQueryFilter("hello", "tag", "daily")).toBe("hello tag:daily");
    });

    it("accumulates tags", () => {
      expect(addQueryFilter("tag:daily", "tag", "work")).toBe(
        "tag:daily tag:work"
      );
    });

    it("replaces a boolean instead of contradicting it", () => {
      expect(addQueryFilter("pinned:true", "pinned", "false")).toBe(
        "pinned:false"
      );
    });

    it("replaces a value in a single value field", () => {
      expect(addQueryFilter("archived:true", "archived", "false")).toBe(
        "archived:false"
      );
    });

    it("does not duplicate an identical tag", () => {
      expect(addQueryFilter("tag:daily", "tag", "daily")).toBe("tag:daily");
    });

    it("quotes values that need it", () => {
      expect(addQueryFilter("hello", "tag", "my tag")).toBe(
        'hello tag:"my tag"'
      );
    });
  });

  describe("removeQueryFilter", () => {
    it("removes every value of a field", () => {
      expect(removeQueryFilter("hello tag:daily tag:work", "tag")).toBe(
        "hello"
      );
    });

    it("removes only the matching value when one is given", () => {
      expect(removeQueryFilter("tag:daily tag:work", "tag", "daily")).toBe(
        "tag:work"
      );
    });

    it("leaves other fields alone", () => {
      expect(removeQueryFilter("tag:daily pinned:true", "tag")).toBe(
        "pinned:true"
      );
    });

    it("matches quoted values", () => {
      expect(removeQueryFilter('tag:"my tag" tag:work', "tag", "my tag")).toBe(
        "tag:work"
      );
    });
  });

  describe("clearQueryFilters", () => {
    it("removes every filter but keeps the text", () => {
      expect(
        clearQueryFilters(
          "hello tag:daily pinned:true created_after:2024-01-01"
        )
      ).toBe("hello");
    });

    it("leaves a plain text query untouched", () => {
      expect(clearQueryFilters("hello world")).toBe("hello world");
    });
  });
});
