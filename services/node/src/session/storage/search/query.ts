/** The most distinct words of a query a search uses; the search drops the rest. */
const MAX_SESSION_SEARCH_WORDS = 8;
const hasLetterOrDigit = /[\p{L}\p{N}]/u;

/**
 * An FTS5 `MATCH` expression for what a person typed: each whitespace-separated
 * word as a quoted string, so a quote, `OR`, `NEAR`, `*`, `:` or `^` is text and
 * never syntax, and the last word as a prefix, so a search finds a word while a person
 * types it. The tokenizer splits a quoted word the way it split the indexed text.
 * A word with no letter or digit has nothing to match and drops out, and at
 * most eight distinct words stay. `undefined` when no word remains.
 */
export const matchExpressionOf = (query: string): string | undefined => {
  const words = [
    ...new Set(
      query.split(/\s+/u).filter((word) => hasLetterOrDigit.test(word)),
    ),
  ].slice(0, MAX_SESSION_SEARCH_WORDS);
  if (words.length === 0) return undefined;
  return `${words.map((word) => `"${word.replaceAll('"', '""')}"`).join(" ")}*`;
};
