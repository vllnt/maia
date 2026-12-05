import type { LocalNodeCallResult } from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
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
import type { CliNodeCall } from "../../local-node/index.js";

/** What `session search` needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type SearchContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type Found = LocalNodeCallResult<"session.search">;

/** The most hits one page holds. */
const MAX_PAGE = 50;

const readSearch = (tokens: readonly string[]) => {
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

/** One hit as `<session>`, where it matched (`title`, or the role of the message) and its snippet. */
const hitLine = (hit: Found["items"][number]): string =>
  `${hit.sessionId}\t${hit.field === "title" ? "title" : hit.role}\t${cell(hit.snippet.text)}`;

/** The query as one shell word when it holds more than letters, digits and spaces. */
const quoted = (query: string): string =>
  /^[\p{L}\p{N}_ .-]+$/u.test(query)
    ? query
    : `'${query.replaceAll("'", String.raw`'\''`)}'`;

const searchText = (
  { items, nextCursor }: Found,
  input: ReturnType<typeof readSearch>,
): string => {
  if (items.length === 0) return "No Session matches.\n";
  const more =
    nextCursor === undefined
      ? []
      : [
          `More: maia session search ${quoted(input.query)}${
            input.projectId === undefined ? "" : ` --project ${input.projectId}`
          } --after ${nextCursor}`,
        ];
  return `${[...items.map((hit) => hitLine(hit)), ...more].join("\n")}\n`;
};

/**
 * `maia session search <query> [--project <project-id>] [--limit <1..50>] [--after <cursor>]`:
 * the Sessions whose title or messages hold every word of the query, the
 * closer matches first, one hit per line. The words of the query join with a
 * space; the Node ranks and pages the hits.
 */
export const runSessionSearch = (
  tokens: readonly string[],
  context: SearchContext,
): Effect.Effect<number, never, Crypto.Crypto> => {
  const input = readSearch(tokens);
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Session search is unavailable.");
  return Effect.map(call("session.search", input), (result) =>
    writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "session.search" as const,
        result: value,
      }),
      toText: ({ result: value }) => searchText(value, input),
    }),
  );
};
