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

/**
 * Helpers for building a search query out of `field:value` filters.
 *
 * The query syntax itself lives in `@notesnook/core` (`transformQuery`); these
 * helpers only add and remove tokens from the query string so the UI can offer
 * filters without the user having to remember the syntax. Keeping them pure
 * means the token rules stay testable.
 */

/** Every `field:value` filter the query syntax understands. */
export const QUERY_FILTER_FIELDS = [
  "title",
  "content",
  "tag",
  "color",
  "tagged",
  "colored",
  "in_notebook",
  "pinned",
  "locked",
  "readonly",
  "favorite",
  "archived",
  "created_before",
  "created_after",
  "edited_before",
  "edited_after"
] as const;

/**
 * Filters that hold more than one value at a time (`tag:a tag:b`). Everything
 * else holds a single value, so setting it replaces what was there.
 */
const MULTI_VALUE_FIELDS: readonly string[] = ["tag", "color"];

/** The field of a `field:value` token, or undefined when it is free text. */
export function getFilterField(token: string): string | undefined {
  const separator = token.indexOf(":");
  if (separator <= 0) return undefined;

  const field = token.slice(0, separator).toLowerCase();
  return (QUERY_FILTER_FIELDS as readonly string[]).includes(field)
    ? field
    : undefined;
}

/**
 * Splits a query into tokens, keeping quoted values (`tag:"my tag"`) in one
 * piece. Mirrors how `@notesnook/core` tokenizes the same query.
 */
export function splitQueryTokens(query: string): string[] {
  const tokens: string[] = [];
  let buffer = "";
  let isQuoted = false;

  for (const char of query) {
    if (char === '"') isQuoted = !isQuoted;

    if (char === " " && !isQuoted) {
      if (buffer) tokens.push(buffer);
      buffer = "";
    } else {
      buffer += char;
    }
  }
  if (buffer) tokens.push(buffer);

  return tokens;
}

function unquote(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  return value.slice(1, -1).replace(/""/g, '"');
}

/** Every filter field present in the query. */
export function getQueryFilterFields(query: string): Set<string> {
  const fields = new Set<string>();
  for (const token of splitQueryTokens(query)) {
    const field = getFilterField(token);
    if (field) fields.add(field);
  }
  return fields;
}

/** Every value applied to `field`, with quotes removed. */
export function getQueryFilterValues(query: string, field: string): string[] {
  const values: string[] = [];
  for (const token of splitQueryTokens(query)) {
    if (getFilterField(token) !== field) continue;
    values.push(unquote(token.slice(token.indexOf(":") + 1)));
  }
  return values;
}

/**
 * Formats a filter token. Only values containing whitespace are quoted: a
 * quoted date would no longer parse as a date.
 */
export function formatQueryFilter(field: string, value: string): string {
  const needsQuotes = value === "" || /[\s"]/.test(value);
  const formatted = needsQuotes ? `"${value.replace(/"/g, '""')}"` : value;
  return `${field}:${formatted}`;
}

/**
 * Adds a filter to the query, replacing the existing value for single value
 * fields and accumulating values for tags and colors.
 */
export function addQueryFilter(
  query: string,
  field: string,
  value: string
): string {
  const token = formatQueryFilter(field, value);
  const isMultiValue = MULTI_VALUE_FIELDS.includes(field);

  const tokens = splitQueryTokens(query).filter((existing) => {
    if (getFilterField(existing) !== field) return true;
    // keep any other value of a multi value field, drop everything else
    return isMultiValue && existing !== token;
  });
  tokens.push(token);

  return tokens.join(" ");
}

/**
 * Removes a filter from the query. Without a value every token of the field is
 * removed, otherwise only a matching value of that field is.
 */
export function removeQueryFilter(
  query: string,
  field: string,
  value?: string
): string {
  const token =
    value === undefined ? undefined : formatQueryFilter(field, value);

  return splitQueryTokens(query)
    .filter((existing) => {
      if (getFilterField(existing) !== field) return true;
      if (token === undefined) return false;
      return existing !== token;
    })
    .join(" ");
}

/** Removes every filter from the query, keeping the free text. */
export function clearQueryFilters(query: string): string {
  return splitQueryTokens(query)
    .filter((token) => !getFilterField(token))
    .join(" ");
}
