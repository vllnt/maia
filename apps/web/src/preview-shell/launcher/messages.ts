/**
 * What the launcher lists of the Node's search over what Sessions say: the
 * words it sends, and the one group its hits make. The sidebar's own rows find a
 * Session by its title; the Node finds it by any message too, and each hit
 * opens the Session the sidebar already lists.
 */

import { hasFilters, parseQuery } from "./filters";
import {
  GROUP_LABELS,
  GROUP_LIMIT,
  type LauncherGroup,
  type LauncherItem,
} from "./rank";

/** The fewest characters a search sends: one letter matches most of what a Node holds. */
export const MIN_SEARCH_CHARACTERS = 2;
/** The Node's limit on a query, in UTF-8 bytes. */
const MAX_SEARCH_BYTES = 256;
/** The rows of the group: the cap of every group. */
export const MESSAGE_ROW_LIMIT = GROUP_LIMIT;

/** One hit of the Node's search: the Session and the snippet where its words matched. */
export type MessageHit = {
  readonly sessionId: string;
  readonly snippet: {
    readonly ranges: readonly {
      readonly end: number;
      readonly start: number;
    }[];
    readonly text: string;
  };
};

const encoder = new TextEncoder();

/**
 * The words of a query to send to the Node, with each run of white space and
 * control characters as one space; none when the query is too short, holds a
 * typed filter (which narrows the Sessions the sidebar lists) or is longer
 * than the Node takes.
 */
export const searchTextOf = (query: string): string | undefined => {
  const parsed = parseQuery(query);
  if (hasFilters(parsed)) return undefined;
  const text = parsed.text.replaceAll(/[\s\p{Cc}]+/gu, " ").trim();
  return text.length < MIN_SEARCH_CHARACTERS ||
    encoder.encode(text).length > MAX_SEARCH_BYTES
    ? undefined
    : text;
};

const sessionIdOf = (item: LauncherItem): string | undefined =>
  item.kind === "session" ? item.id.slice("session:".length) : undefined;

/** The Sessions the sidebar lists, by Session identifier. */
const listedSessions = (items: readonly LauncherItem[]) =>
  new Map(
    items.flatMap((item) => {
      const id = sessionIdOf(item);
      return id === undefined ? [] : [[id, item] as const];
    }),
  );

/** A Session's own row with the snippet as its title, the matched ranges to mark, and the Session's title beneath. */
const messageRowOf = (
  own: LauncherItem,
  { ranges, text }: MessageHit["snippet"],
): LauncherItem => ({
  ...own,
  keywords: [],
  matches: ranges,
  subtitle: own.title,
  title: text,
});

/**
 * The Sessions the Node found through their messages, one row each at its
 * first hit: the snippet as the title, the Session's own title beneath, and
 * the Session's own target. A hit for a Session the sidebar does not list,
 * or that `shown` already holds, adds no row.
 */
export const messageGroupOf = (
  items: readonly LauncherItem[],
  shown: readonly LauncherGroup[],
  hits: readonly MessageHit[],
): readonly LauncherGroup[] => {
  const known = listedSessions(items);
  const held = new Set(
    shown.flatMap(({ items: rows }) => rows.map(({ id }) => id)),
  );
  const rows = hits.reduce<LauncherItem[]>((found, { sessionId, snippet }) => {
    const own = known.get(sessionId);
    return own === undefined ||
      held.has(own.id) ||
      found.some(({ id }) => id === own.id)
      ? found
      : [...found, messageRowOf(own, snippet)];
  }, []);
  return rows.length === 0
    ? []
    : [
        {
          id: "messages",
          items: rows.slice(0, MESSAGE_ROW_LIMIT),
          label: GROUP_LABELS.messages,
        },
      ];
};

type Range = { readonly end: number; readonly start: number };
type Run = {
  readonly marked: boolean;
  readonly start: number;
  readonly text: string;
};

/**
 * A title in the runs a row prints, each from its `start` and `marked` where
 * the words matched. A range that overlaps the one before it, or falls
 * outside the title, adds no mark.
 */
export const segmentsOf = (
  title: string,
  matches: readonly Range[],
): readonly Run[] => {
  const cuts = matches
    .toSorted((left, right) => left.start - right.start)
    .filter(
      ({ end, start }, index, all) =>
        start >= (all[index - 1]?.end ?? 0) &&
        start < end &&
        end <= title.length,
    );
  const runs = cuts.flatMap(({ end, start }, index): readonly Run[] => {
    const before = cuts[index - 1]?.end ?? 0;
    return [
      ...(start > before
        ? [{ marked: false, start: before, text: title.slice(before, start) }]
        : []),
      { marked: true, start, text: title.slice(start, end) },
    ];
  });
  const rest = cuts.at(-1)?.end ?? 0;
  return rest < title.length
    ? [...runs, { marked: false, start: rest, text: title.slice(rest) }]
    : runs;
};
