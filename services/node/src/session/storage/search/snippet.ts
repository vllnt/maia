import {
  MAX_SESSION_SEARCH_SNIPPET_LENGTH,
  MAX_SESSION_SEARCH_SNIPPET_RANGES,
} from "@maiaos/protocol";

/** What FTS5 puts around each matched word: control characters that no Session title or turn carries in practice. */
export const MATCH_START = "\u0001";
export const MATCH_END = "\u0002";

const ELLIPSIS = "…";
/** The last code point a single UTF-16 unit holds; a code point above it takes two. */
const MAX_BMP_UNIT = 65_535;
const WHITESPACE = /\s/u;

type Range = { readonly end: number; readonly start: number };
export type SearchSnippet = {
  readonly ranges: readonly Range[];
  readonly text: string;
};

/**
 * The text with each run of white space as one space, trimmed, and no marker,
 * and where each marked match falls in it. A marker with no partner is
 * ignored, and a match left open runs to the end.
 */
const unmarked = (marked: string): SearchSnippet => {
  let text = "";
  const ranges: Range[] = [];
  let space = false;
  let wantStart = false;
  let start: number | undefined;
  const close = (): void => {
    if (start !== undefined && text.length > start)
      ranges.push({ end: text.length, start });
    start = undefined;
  };
  (marked.match(/[\s\S]/gu) ?? []).forEach((unit) => {
    if (unit === MATCH_START) {
      wantStart = start === undefined;
    } else if (unit === MATCH_END) {
      close();
      wantStart = false;
    } else if (WHITESPACE.test(unit)) {
      space = text.length > 0;
    } else {
      if (space) text += " ";
      space = false;
      if (wantStart) start = text.length;
      wantStart = false;
      text += unit;
    }
  });
  close();
  return { ranges, text };
};

/** A text cut to fit the bound with an ellipsis, never through a surrogate pair; `kept` counts the characters it keeps. */
const cutOf = (text: string): { kept: number; text: string } => {
  const room = MAX_SESSION_SEARCH_SNIPPET_LENGTH - ELLIPSIS.length;
  // A code point beyond the 16-bit range starts at `room - 1` and ends after the cut.
  const splitsPair = (text.codePointAt(room - 1) ?? 0) > MAX_BMP_UNIT;
  const kept = text.slice(0, splitsPair ? room - 1 : room).trimEnd();
  return { kept: kept.length, text: `${kept}${ELLIPSIS}` };
};

/**
 * The bounded snippet of a text FTS5 marked with `MATCH_START` and
 * `MATCH_END`: one line of at most 240 characters, and each match as the UTF-16
 * range of the characters the `String.slice` of the text gives. A text over
 * the bound loses its tail and ends with an ellipsis; a match in the lost tail
 * drops out. Never empty, so a hit always shows something.
 */
export const snippetOf = (marked: string): SearchSnippet => {
  const { ranges, text } = unmarked(marked);
  if (text.length === 0) return { ranges: [], text: ELLIPSIS };
  const bounded =
    text.length <= MAX_SESSION_SEARCH_SNIPPET_LENGTH
      ? { kept: text.length, text }
      : cutOf(text);
  return {
    ranges: ranges
      .map(({ end, start }) => ({ end: Math.min(end, bounded.kept), start }))
      .filter(({ end, start }) => start < end)
      .slice(0, MAX_SESSION_SEARCH_SNIPPET_RANGES),
    text: bounded.text,
  };
};
