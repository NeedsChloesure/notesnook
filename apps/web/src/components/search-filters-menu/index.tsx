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

import { SortOptions } from "@notesnook/core";
import { strings } from "@notesnook/intl";
import { MenuItem } from "@notesnook/ui";
import { db } from "../../common/db";
import { Menu } from "../../hooks/use-menu";
import { Circle } from "../icons";
import {
  addQueryFilter,
  clearQueryFilters,
  getQueryFilterFields,
  getQueryFilterValues,
  removeQueryFilter
} from "../../utils/search-filters";

/** Boolean filters offered by the menu, in display order. */
const BOOLEAN_FILTERS: { field: string; title: () => string }[] = [
  { field: "archived", title: () => strings.archive() },
  { field: "pinned", title: () => strings.pinned() },
  { field: "favorite", title: () => strings.favorite() },
  { field: "locked", title: () => strings.lock() },
  { field: "readonly", title: () => strings.readOnly() }
];

const BY_TITLE: SortOptions = { sortBy: "title", sortDirection: "asc" };
/**
 * How many tags, colors and values the menu offers. The lists are cut off so
 * that a vault with thousands of tags still opens a usable menu.
 */
const MAX_VALUES = 100;

type MenuOptions = {
  /** Read when an item is clicked: the menu outlives any single filter. */
  getQuery: () => string;
  onApply: (query: string) => void;
};

/**
 * Opens a menu for filtering search results.
 *
 * Every filter is applied by writing its `field:value` token into the search
 * query, so the menu produces exactly the query the user could have typed,
 * without having to remember the syntax or the exact tag and color names.
 */
export async function showSearchFiltersMenu(
  options: MenuOptions & { target: HTMLElement }
) {
  const { target, getQuery, onApply } = options;

  // Read up front so the menu can tick the filters that are already applied.
  const [tags, colors] = await Promise.all([
    db.tags.all.limit(MAX_VALUES).items(undefined, BY_TITLE),
    db.colors.all.limit(MAX_VALUES).items(undefined, BY_TITLE)
  ]);

  const applied = getQueryFilterFields(getQuery());

  const items: MenuItem[] = [
    valueFilter({
      field: "tag",
      title: strings.tags(),
      values: tags.map((tag) => tag.title),
      getQuery,
      onApply
    }),
    valueFilter({
      field: "color",
      title: strings.colors(),
      values: colors.map((color) => color.title),
      // Show a swatch of the actual color next to its name.
      previews: new Map(colors.map((color) => [color.title, color.colorCode])),
      getQuery,
      onApply
    }),
    { type: "separator", key: "boolean-filters-separator" },
    ...BOOLEAN_FILTERS.map(
      (filter): MenuItem => ({
        type: "button",
        key: `filter-${filter.field}`,
        title: filter.title(),
        isChecked: applied.has(filter.field),
        onClick: () => {
          const query = getQuery();
          onApply(
            getQueryFilterFields(query).has(filter.field)
              ? removeQueryFilter(query, filter.field)
              : addQueryFilter(query, filter.field, "true")
          );
        }
      })
    ),
    { type: "separator", key: "clear-filters-separator" },
    {
      type: "button",
      key: "clear-filters",
      title: strings.clear(),
      isDisabled: applied.size === 0,
      onClick: () => onApply(clearQueryFilters(getQuery()))
    }
  ];

  Menu.openMenu(items, {
    position: {
      target,
      location: "below",
      isTargetAbsolute: true,
      align: "end",
      yOffset: 8
    }
  });
}

/**
 * A submenu with one entry per value of a filter. Selecting an entry toggles
 * it, so the same menu both applies and removes a filter.
 */
function valueFilter(
  options: MenuOptions & {
    field: string;
    title: string;
    values: string[];
    /** Optional preview per value, e.g. a color's hex code. */
    previews?: Map<string, string>;
  }
): MenuItem {
  const { field, title, values, previews, getQuery, onApply } = options;

  return {
    type: "button",
    key: `filter-${field}`,
    title,
    menu: {
      title,
      items: values.length
        ? values.map((value): MenuItem => {
            const preview = previews?.get(value);
            return {
              type: "button",
              key: `${field}-${value}`,
              title: value,
              ...(preview
                ? {
                    icon: Circle.path,
                    styles: { icon: { color: preview } }
                  }
                : {}),
              isChecked: hasValue(getQuery(), field, value),
              onClick: () => {
                const query = getQuery();
                onApply(
                  hasValue(query, field, value)
                    ? removeQueryFilter(query, field, value)
                    : addQueryFilter(query, field, value)
                );
              }
            };
          })
        : [
            {
              type: "button",
              key: `${field}-empty`,
              title: strings.noResultsFound(),
              isDisabled: true
            }
          ]
    }
  };
}

/**
 * Whether `value` is already applied to `field`. Values are compared the way
 * the query matches them: tag and color names are case insensitive, so an
 * applied `tag:Work` still ticks `work`.
 */
function hasValue(query: string, field: string, value: string) {
  return getQueryFilterValues(query, field).some(
    (applied) => applied.toLowerCase() === value.toLowerCase()
  );
}
