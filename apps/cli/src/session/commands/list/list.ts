import {
  MAX_SESSION_SETTLED_IDLE_SECONDS,
  mergeNodePages,
  type NodeAnswer,
  type SessionListResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  formatMerged,
  listEach,
  writeMerged,
} from "../../../address-space/index.js";
import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  LABEL_OPTION,
  type ParsedOptions,
  parseOptionsWith,
  readCursor,
  readDuration,
  readLabels,
  readPageSize,
  requireOneLabelPerOption,
  requirePositionals,
} from "../../../command-line/index.js";
import type { CliNodeResult } from "../../../local-node/index.js";
import type { ListSessionsInput } from "../../client/index.js";
import {
  formatMergedSessions,
  writeSessionResult,
} from "../../output/index.js";
import {
  hitCells,
  NO_MATCH,
  readSessionSearch,
  searchOn,
  type SessionSearchPage,
  writeSearch,
} from "../../search/index.js";

/** `--settled [--idle-for <duration>]`; an idle time alone has nothing to apply to. */
const readSettled = ({
  flags,
  options,
}: ParsedOptions): Pick<ListSessionsInput, "idleForSeconds" | "settled"> => {
  const idleFor = options.get("--idle-for");
  if (!flags.has("--settled")) {
    if (idleFor !== undefined)
      throw new CliArgumentError("Use '--idle-for' with '--settled'.");
    return {};
  }
  return {
    ...(idleFor === undefined
      ? {}
      : {
          idleForSeconds: readDuration(idleFor, "--idle-for", {
            max: MAX_SESSION_SETTLED_IDLE_SECONDS,
            min: 1,
          }),
        }),
    settled: true,
  };
};

/** A list names one Project with `--project`, or every Project with `--all` or its alias `--all-nodes`. */
const requireOneScope = (
  projectId: string | undefined,
  flags: ReadonlySet<string>,
) => {
  const everyProject = flags.has("--all") || flags.has("--all-nodes");
  if ((projectId === undefined) === !everyProject)
    throw new CliArgumentError(
      "Use one of '--project', '--all' or '--all-nodes'.",
    );
};

/** `--parent <session-id>` keeps the direct children of that Session. */
const readParent = (
  options: ParsedOptions["options"],
): Pick<ListSessionsInput, "parentSessionId"> => {
  const parentSessionId = options.get("--parent");
  return parentSessionId === undefined ? {} : { parentSessionId };
};

/** The `--attention` and `--snoozed` filters as the list takes them. */
const readListFlags = (flags: ReadonlySet<string>) => ({
  ...(flags.has("--attention") ? { attention: true as const } : {}),
  ...(flags.has("--snoozed") ? { snoozed: true as const } : {}),
});

/**
 * The person's list without the Sessions they snoozed, unless `--snoozed`
 * asked for those alone. It leaves them out here, from `snoozedUntil`, so a
 * Node of an older release still takes the request it knows.
 */
const keptOf =
  (input: { readonly snoozed?: true }) =>
  (
    result: CliNodeResult<SessionListResult>,
  ): CliNodeResult<SessionListResult> =>
    input.snoozed === true || !result.ok
      ? result
      : {
          ...result,
          value: {
            ...result.value,
            items: result.value.items.filter(
              ({ snoozedUntil }) => snoozedUntil === undefined,
            ),
          },
        };

const SESSION_LIST_FLAGS = new Set([
  "--all",
  "--all-nodes",
  "--attention",
  "--settled",
  "--snoozed",
]);

/** One Project with `--project`, or the whole Node with `--all` (or `--all-nodes`), filtered. */
const readSessionList = (tokens: readonly string[]): ListSessionsInput => {
  requireOneLabelPerOption(tokens);
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set([
      "--after",
      "--idle-for",
      "--label",
      "--limit",
      "--parent",
      "--project",
      "--state",
    ]),
    allowedFlags: SESSION_LIST_FLAGS,
    repeatable: LABEL_OPTION,
  });
  requirePositionals(parsed.positionals, 0);
  const projectId = parsed.options.get("--project");
  requireOneScope(projectId, parsed.flags);
  const states = parsed.options.get("--state")?.split(",");
  return {
    afterCursor: readCursor(parsed.options.get("--after")),
    ...readSettled(parsed),
    limit: readPageSize(parsed.options.get("--limit")),
    ...readLabels(parsed.options.get("--label")),
    ...readParent(parsed.options),
    ...(projectId === undefined ? {} : { projectId }),
    ...readListFlags(parsed.flags),
    ...(states === undefined ? {} : { states }),
  };
};

const writeSessionList = (
  result: CliNodeResult<SessionListResult>,
  context: CommandContext,
): number =>
  writeSessionResult(result, context, (value) => ({
    command: "session.list",
    result: value,
  }));

/**
 * `maia session list`: one Node's Sessions as before, or, with `--all` or
 * `--all-nodes`, without `--node` and with remote Nodes, every Node's, each
 * labeled with its Node and marked `unknown` when it did not answer. A Project's Sessions are on the Node its route chose.
 */
export const runSessionList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readSessionList(tokens);
    const kept = keptOf(input);
    if (input.projectId !== undefined)
      return writeSessionList(
        kept(yield* context.dependencies.listSessions(input)),
        context,
      );
    return yield* listEach<SessionListResult>(context, {
      merged: (answers) => writeMergedSessions(context, answers),
      paged: input.afterCursor !== "0",
      read: (dependencies) =>
        Effect.map(dependencies.listSessions(input), kept),
      sole: (result) => writeSessionList(result, context),
    });
  });

/** Every Node's Sessions and attention, each labeled with its Node. */
const writeMergedSessions = (
  context: CommandContext,
  answers: readonly NodeAnswer<SessionListResult>[],
): number => {
  const { items, nodes } = mergeNodePages(answers);
  const attention = answers.flatMap(({ node, result }) =>
    result.ok
      ? (result.value.attention ?? []).map((item) => ({ ...item, node }))
      : [],
  );
  const result = {
    ...(attention.length === 0 ? {} : { attention }),
    items,
    method: "session.list" as const,
    nodes,
  };
  return writeMerged(
    context,
    { command: "session.list" as const, result },
    formatMergedSessions,
  );
};

/**
 * `maia session search`: one Node's page as before, or, without `--node`,
 * `--project` or `--after` and with remote Nodes, every Node's hits, each
 * labeled with its Node and in that Node's order, then every Node searched
 * and each one that did not answer. A Project's hits are on the Node its
 * route chose; a cursor pages one Node.
 */
export const runSessionSearch = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const input = readSessionSearch(tokens);
  if (context.dependencies.searchSessions === undefined)
    throw new CliArgumentError("Session search is unavailable.");
  const read = searchOn(input);
  const sole = writeSearch(context, input);
  if (input.projectId !== undefined)
    return Effect.map(read(context.dependencies), sole);
  return listEach<SessionSearchPage>(context, {
    merged: (answers) => writeMergedSearch(context, answers),
    paged: input.afterCursor !== undefined,
    read,
    sole,
  });
};

/** Every Node's hits under a NODE column, each Node's next page or failure, then the Nodes searched. */
const writeMergedSearch = (
  context: CommandContext,
  answers: readonly NodeAnswer<SessionSearchPage>[],
): number =>
  writeMerged(
    context,
    {
      command: "session.search" as const,
      result: { ...mergeNodePages(answers), method: "session.search" as const },
    },
    ({ result }) =>
      `${formatMerged(result, hitCells, {
        empty: NO_MATCH,
        headers: ["SESSION", "MATCH", "SNIPPET"],
      })}searched: ${result.nodes.map(({ node }) => node).join(", ")}\n`,
  );
