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
 * Relevance ranking for note search.
 *
 * Note search draws from three sources that do not share a scale:
 *
 * 1. `notes_fts`   — SQLite FTS5 bm25 over titles.
 * 2. `content_fts` — SQLite FTS5 bm25 over note bodies.
 * 3. `REGEXP`      — a fallback that only exists to serve query tokens too
 *                    short for the trigram index (see `compileExpression` in
 *                    `api/lookup.ts`, which reports them with a rank of 0).
 *
 * bm25 in FTS5 is *negative*, and a more negative value means a better match.
 * The two FTS tables are also weighted independently (`bm25(1.0, 10.0)` vs
 * `bm25(1.0, 1.0, 10.0)`), so their raw magnitudes are not comparable to each
 * other either. Summing them directly — or adding a plain `1` for a regex hit,
 * as the previous implementation did — produces an ordering that is dominated
 * by whichever source happens to use the larger numbers.
 *
 * This module instead maps every hit onto a single positive score where a
 * larger number always means *more relevant*:
 *
 *     score = normalized bm25 term(s) + explicit boost(s)
 *
 * Each FTS source is normalized against its own best hit so that a title match
 * and a content match of equal quality contribute equally, and the boost
 * constants then encode the two product decisions that matter: a title hit
 * outranks a body hit, and a real full-text hit outranks a regex-only hit.
 */

export type SearchMatchType = "title" | "content";

/** A row returned by one of the FTS tables. */
export type FtsMatch = {
  id: string;
  type: SearchMatchType;
  /** FTS5 bm25 score: negative, more negative = better. */
  rank: number;
};

/** A row returned by the REGEXP fallback, which has no relevance score. */
export type RegexMatch = {
  id: string;
  type: SearchMatchType;
};

export type RankedMatch = {
  id: string;
  /** Every source that matched this note. Empty means a fuzzy/typo match. */
  types: SearchMatchType[];
  /** Higher is more relevant. */
  score: number;
};

/** Tie-breaker weights layered on top of the normalized bm25 term. */
export const RANKING_WEIGHTS = {
  /** A title hit is a stronger signal than a body hit. */
  titleBoost: 0.5,
  contentBoost: 0.25,
  /**
   * Regex hits are strictly below full-text hits of the same type, so a note
   * matched only through a short token can never outrank a real FTS match.
   */
  regexTitleBoost: 0.2,
  regexContentBoost: 0.1
} as const;

/**
 * Combines every source for a note into one score and returns the notes
 * ordered best-match-first.
 *
 * Ties keep the order in which the sources were scanned, so the result is
 * deterministic for a given input.
 */
export function mergeSearchMatches(
  ftsMatches: readonly FtsMatch[] = [],
  regexMatches: readonly RegexMatch[] = []
): RankedMatch[] {
  const matches = new Map<string, RankedMatch>();

  const addType = (match: RankedMatch, type: SearchMatchType) => {
    if (!match.types.includes(type)) match.types.push(type);
  };

  // Normalize each FTS source against its own best hit so the two tables'
  // independently weighted bm25 scores become comparable.
  const bestRank: Record<SearchMatchType, number> = { title: 0, content: 0 };
  for (const { type, rank } of ftsMatches) {
    const magnitude = Math.abs(rank);
    if (magnitude > bestRank[type]) bestRank[type] = magnitude;
  }

  for (const { id, type, rank } of ftsMatches) {
    let match = matches.get(id);
    if (!match) {
      match = { id, types: [], score: 0 };
      matches.set(id, match);
    }

    const normalized = bestRank[type] > 0 ? Math.abs(rank) / bestRank[type] : 1;
    match.score +=
      normalized +
      (type === "title"
        ? RANKING_WEIGHTS.titleBoost
        : RANKING_WEIGHTS.contentBoost);
    addType(match, type);
  }

  for (const { id, type } of regexMatches) {
    let match = matches.get(id);
    if (!match) {
      match = { id, types: [], score: 0 };
      matches.set(id, match);
    }

    match.score +=
      type === "title"
        ? RANKING_WEIGHTS.regexTitleBoost
        : RANKING_WEIGHTS.regexContentBoost;
    addType(match, type);
  }

  return orderMatchesByRelevance(Array.from(matches.values()), "desc");
}

/**
 * Orders ranked matches for display.
 *
 * `desc` ("most relevant first") is both the stored default for search and the
 * label the UI shows, so an unspecified direction must mean best-match-first.
 */
export function orderMatchesByRelevance(
  values: readonly RankedMatch[],
  sortDirection?: "asc" | "desc"
): RankedMatch[] {
  return [...values].sort(
    sortDirection === "asc"
      ? (a, b) => a.score - b.score
      : (a, b) => b.score - a.score
  );
}

/** Tokens shorter than this are never fuzzily matched: within a 1-edit budget
 * a 2 character token would match almost any word. */
export const MIN_FUZZY_TOKEN_LENGTH = 3;
/** Minimum average token similarity for a fuzzy (typo) match to be kept. */
export const MIN_FUZZY_SCORE = 0.6;
/** Upper bound on fuzzy fallback results; it is a safety net, not a search. */
export const MAX_FUZZY_RESULTS = 25;

/**
 * Finds notes whose title is a close misspelling of the query.
 *
 * This is the fallback used when full-text search finds nothing, so it is
 * deliberately limited to titles, requires *every* query token to match
 * (mirroring the AND semantics of the FTS query) and keeps a minimum
 * similarity floor to avoid surfacing unrelated notes.
 */
export function fuzzyTitleMatches<
  T extends { id: string; title?: string | null }
>(
  query: string,
  items: readonly T[],
  limit: number = MAX_FUZZY_RESULTS
): { id: string; score: number }[] {
  const queryTokens = tokenize(query).filter(
    (token) => token.length >= MIN_FUZZY_TOKEN_LENGTH
  );
  if (!queryTokens.length) return [];

  const results: { id: string; score: number }[] = [];
  for (const item of items) {
    if (!item.title) continue;

    const score = titleSimilarity(queryTokens, item.title);
    if (score < MIN_FUZZY_SCORE) continue;

    results.push({ id: item.id, score });
  }

  return results.sort((a, b) => b.score - a.score).slice(0, Math.max(limit, 0));
}

/** Splits text into comparable lowercase, diacritic-free word tokens. */
export function tokenize(text: string): string[] {
  return normalizeForSearch(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Lowercases and strips diacritics for comparison. */
export function normalizeForSearch(text: string): string {
  return removeDiacritics(text).toLowerCase();
}

/** Strips combining marks left behind by NFD decomposition. */
export function removeDiacritics(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Average similarity of the query tokens against a title, or 0 when any query
 * token has no close counterpart in the title.
 */
function titleSimilarity(
  queryTokens: readonly string[],
  title: string
): number {
  const titleTokens = tokenize(title);
  if (!titleTokens.length) return 0;

  let total = 0;
  for (const queryToken of queryTokens) {
    let best = 0;
    for (const titleToken of titleTokens) {
      // Cheap rejection: two tokens further apart in length than the edit
      // budget can never be within it, so skip the O(n^2) distance.
      if (
        Math.abs(queryToken.length - titleToken.length) >
        maxEditDistance(queryToken.length)
      )
        continue;

      const similarity = tokenSimilarity(queryToken, titleToken);
      if (similarity > best) best = similarity;
      if (best === 1) break;
    }

    if (best < MIN_FUZZY_SCORE) return 0;
    total += best;
  }

  return total / queryTokens.length;
}

/** Similarity of two tokens in [0, 1]; 0 when they are too far apart. */
function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;

  const longest = Math.max(a.length, b.length);
  const maxDistance = maxEditDistance(longest);
  const distance = boundedDamerauLevenshtein(a, b, maxDistance);
  if (distance > maxDistance) return 0;

  return 1 - distance / longest;
}

/** How many edits a token of the given length may differ by. */
export function maxEditDistance(length: number): number {
  if (length <= 4) return 1;
  if (length <= 8) return 2;
  return 3;
}

/**
 * Optimal string alignment distance (Levenshtein plus adjacent transpositions),
 * abandoned as soon as it provably exceeds `maxDistance`.
 *
 * Returns a value greater than `maxDistance` when the tokens are too far apart,
 * which is all the callers need to know.
 */
export function boundedDamerauLevenshtein(
  a: string,
  b: string,
  maxDistance: number
): number {
  const aLength = a.length;
  const bLength = b.length;

  if (aLength === 0) return bLength;
  if (bLength === 0) return aLength;
  if (Math.abs(aLength - bLength) > maxDistance) return maxDistance + 1;

  let previous = new Array<number>(bLength + 1);
  let current = new Array<number>(bLength + 1);
  let beforePrevious = new Array<number>(bLength + 1);
  for (let j = 0; j <= bLength; j++) previous[j] = j;

  for (let i = 1; i <= aLength; i++) {
    current[0] = i;
    let rowMinimum = current[0];

    for (let j = 1; j <= bLength; j++) {
      const substitutionCost = a[i - 1] === b[j - 1] ? 0 : 1;

      let value = Math.min(
        previous[j] + 1, // deletion
        current[j - 1] + 1, // insertion
        previous[j - 1] + substitutionCost // substitution
      );

      // transposition of two adjacent characters
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, beforePrevious[j - 2] + 1);
      }

      current[j] = value;
      if (value < rowMinimum) rowMinimum = value;
    }

    // Every remaining cell can only grow, so give up once the whole row is out
    // of budget.
    if (rowMinimum > maxDistance) return maxDistance + 1;

    const recycled = beforePrevious;
    beforePrevious = previous;
    previous = current;
    current = recycled;
  }

  return previous[bLength];
}
