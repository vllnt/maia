/**
 * The launcher's typed filters: `s:needs-you`, `s:failed`, `a:<agent>`,
 * `m:<machine>` and `p:<project>` narrow the Sessions it lists, and the rest
 * of the query searches them as before. A filter word is one token; an
 * unknown prefix stays search text.
 */

import { FAILED_VERB } from "../../../words";

/** Where a Session stands, as the `s:` filter names it. */
export const STATUS_FILTERS = [
  "needs-you",
  "failed",
  "running",
  "idle",
  "done",
] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number];

/** What one Session offers the filters: its status and the names of its Agent, machine and Project. */
export type SessionFacets = {
  readonly agent?: string;
  readonly machine?: string;
  readonly project?: string;
  readonly status: string;
};

export type LauncherFilters = {
  readonly agent?: string;
  readonly machine?: string;
  readonly project?: string;
  readonly status?: StatusFilter;
};

/** A query split into its filters and the words left to search. */
export type ParsedQuery = {
  readonly filters: LauncherFilters;
  readonly text: string;
};

type NameField = Exclude<keyof LauncherFilters, "status">;

const NAME_FIELDS: ReadonlyMap<string, NameField> = new Map<string, NameField>([
  ["a", "agent"],
  ["m", "machine"],
  ["p", "project"],
]);

/** The `s:` value a word names: a whole status or the start of one (`s:need`); none for another word. */
const statusOf = (value: string): StatusFilter | undefined =>
  STATUS_FILTERS.find((status) => status.startsWith(value));

const FILTER_WORD = /^([a-z]):(\S+)$/iu;

/** The filter one word sets; none for a word that stays search text. */
const filterOf = (word: string): LauncherFilters | undefined => {
  const [, prefix = "", raw = ""] = FILTER_WORD.exec(word) ?? [];
  const value = raw.toLowerCase();
  if (prefix.toLowerCase() === "s") {
    const status = statusOf(value);
    return status === undefined ? undefined : { status };
  }
  const field = NAME_FIELDS.get(prefix.toLowerCase());
  return field === undefined ? undefined : { [field]: value };
};

/**
 * Splits a query into its filters and its search words. The last word for
 * a field wins; a prefix the launcher does not know, an empty value or a
 * status that names none stays a search word, so nothing typed disappears.
 */
export const parseQuery = (query: string): ParsedQuery => {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  return words.reduce<ParsedQuery>(
    ({ filters, text }, word) => {
      const filter = filterOf(word);
      return filter === undefined
        ? { filters, text: text === "" ? word : `${text} ${word}` }
        : { filters: { ...filters, ...filter }, text };
    },
    { filters: {}, text: "" },
  );
};

/** Whether a query holds a filter at all. */
export const hasFilters = ({ filters }: ParsedQuery): boolean =>
  Object.keys(filters).length > 0;

const covers = (name: string | undefined, wanted: string | undefined) =>
  wanted === undefined ||
  (name?.toLowerCase().replaceAll(/\s+/gu, "-").includes(wanted) ?? false);

/** Whether a Session's facets pass every filter: a name matches when it holds the value (spaces read as `-`). */
export const passes = (
  facets: SessionFacets,
  { agent, machine, project, status }: LauncherFilters,
): boolean =>
  (status === undefined || facets.status === status) &&
  covers(facets.agent, agent) &&
  covers(facets.machine, machine) &&
  covers(facets.project, project);

/** The hints the empty launcher shows: each filter and what it narrows to. */
export const FILTER_HINTS: readonly {
  readonly example: string;
  readonly label: string;
}[] = [
  { example: "s:needs-you", label: "waits on you" },
  { example: "s:failed", label: FAILED_VERB },
  { example: "a:", label: "by Agent" },
  { example: "m:", label: "by machine" },
  { example: "p:", label: "by Project" },
];
