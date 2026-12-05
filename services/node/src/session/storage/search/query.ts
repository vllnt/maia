/** The most distinct words of a query a search uses; the search drops the rest. */
const MAX_SESSION_SEARCH_WORDS = 8;
const hasLetterOrDigit = /[\p{L}\p{N}]/u;

/**
 * An FTS5 `MATCH` expression for what a person typed: each whitespace-separated
 * word as a quoted string, so a quote, `OR`, `NEAR`, `*`, `:` or `^` is text and
 * never syntax, and the last word as a prefix, so a search finds a word while a person
 * types it. The tokenizer splits a quoted word the way it split the indexed text.
 * A word with no letter or digit has nothing to match and drops out, and at
 * most eight distinct words stay: the first seven others and the last word,
 * the one a person is typing. `undefined` when no word remains.
 */
export const matchExpressionOf = (query: string): string | undefined => {
  const typed = query
    .split(/\s+/u)
    .filter((word) => hasLetterOrDigit.test(word));
  const last = typed.at(-1);
  if (last === undefined) return undefined;
  const words = [
    ...[...new Set(typed)]
      .filter((word) => word !== last)
      .slice(0, MAX_SESSION_SEARCH_WORDS - 1),
    last,
  ];
  return `${words.map((word) => `"${word.replaceAll('"', '""')}"`).join(" ")}*`;
};
