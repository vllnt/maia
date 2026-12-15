import type { SessionSearchParameters, SessionSearchResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readPageSize,
} from "../../command-line/input/index.js";
import type { CliNodeEffect } from "../../local-node/index.js";

/** What `session search` needs of the CLI's context, kept structural so this file stays out of the command-tree cycle; `session list`'s module runs the search on every Node. */
type SearchContext = OutputContext & {
  readonly dependencies: {
    readonly searchSessions?: (
      parameters: SessionSearchParameters,
    ) => CliNodeEffect<SessionSearchResult>;
  };
};

export type SessionSearchPage = SessionSearchResult;
type Hit = SessionSearchPage["items"][number];

/** The most hits one page holds. */
const MAX_PAGE = 50;

export const readSessionSearch = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--project"]),
  );
  const query = parsed.positionals.join(" ").trim();
  if (query.length === 0)
    throw new CliArgumentError(
      "Name what to search for: maia session search <query>.",
    );
  const afterCursor = parsed.options.get("--after");
  const limit = parsed.options.get("--limit");
  const projectId = parsed.options.get("--project");
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...(limit === undefined ? {} : { limit: readPageSize(limit, MAX_PAGE) }),
    ...(projectId === undefined ? {} : { projectId }),
    query,
  };
};

type Search = ReturnType<typeof readSessionSearch>;

/** One hit as `<session>`, where it matched (`title`, or the role of the message) and its snippet. */
export const hitCells = (hit: Hit): string =>
  `${hit.sessionId}\t${hit.field === "title" ? "title" : hit.role}\t${cell(hit.snippet.text)}`;

/** The query as one shell word when it holds more than letters, digits and spaces. */
const quoted = (query: string): string =>
  /^[\p{L}\p{N}_ .-]+$/u.test(query)
    ? query
    : `'${query.replaceAll("'", String.raw`'\''`)}'`;

export const NO_MATCH = "No Session matches.";

const searchText = (
  { items, nextCursor }: SessionSearchPage,
  input: Search,
): string => {
  if (items.length === 0) return `${NO_MATCH}\n`;
  const more =
    nextCursor === undefined
      ? []
      : [
          `More: maia session search ${quoted(input.query)}${
            input.projectId === undefined ? "" : ` --project ${input.projectId}`
          } --after ${nextCursor}`,
        ];
  return `${[...items.map((hit) => hitCells(hit)), ...more].join("\n")}\n`;
};

/** One Node's search. */
export const searchOn =
  (input: Search) =>
  ({ searchSessions }: SearchContext["dependencies"]) =>
    searchSessions === undefined
      ? Effect.die(new Error("Session search is unavailable."))
      : searchSessions(input);

/**
 * One Node's page of `maia session search <query> [--project <project-id>] [--limit <1..50>] [--after <cursor>]`:
 * the Sessions whose title or messages hold every word of the query, the
 * closer matches first, one hit per line. The words of the query join with a
 * space; the Node ranks and pages the hits.
 */
export const writeSearch =
  (context: SearchContext, input: Search) =>
  (result: Effect.Success<ReturnType<ReturnType<typeof searchOn>>>) =>
    writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "session.search" as const,
        result: value,
      }),
      toText: ({ result: value }) => searchText(value, input),
    });
