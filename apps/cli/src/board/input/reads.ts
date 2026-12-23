import {
  type BoardTaskState,
  MAX_BOARD_THREAD_MESSAGES,
  MAX_BOARD_THREAD_PAGE_SIZE,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type ParsedOptions,
  readCursor,
  readPageSize,
  requirePositionals,
} from "../../command-line/input/index.js";

import { agentOf, labelsOf, parse, requireOption } from "./options.js";

const STATE_LIST: readonly BoardTaskState[] = [
  "triage",
  "waiting",
  "ready",
  "claimed",
  "in_review",
  "blocked",
  "completed",
  "failed",
  "cancelled",
];
const STATES: ReadonlySet<string> = new Set(STATE_LIST);

const isState = (value: string): value is BoardTaskState => STATES.has(value);

const readState = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!isState(value))
    throw new CliArgumentError(
      `Option '--state' must be ${STATE_LIST.join(", ")}.`,
    );
  return { state: value };
};

/** A read names no agent to the Node; the CLI echoes `--as` back as the acting agent, which adds no access. */
export type BoardRead<TParameters> = {
  readonly as?: string;
  readonly parameters: TParameters;
};

/** `--workspace`, `--session`, `--project` and `--in-project` scope a task list; given together, they intersect. */
const LIST_SCOPES = [
  ["--workspace", "workspaceId"],
  ["--session", "sessionId"],
  ["--project", "projectId"],
  ["--in-project", "inProjectId"],
] as const;

const readListScope = (options: ParsedOptions["options"]) => {
  const scope = Object.fromEntries(
    LIST_SCOPES.flatMap(([option, field]) => {
      const value = options.get(option);
      return value === undefined ? [] : [[field, value]];
    }),
  );
  if (Object.keys(scope).length === 0)
    throw new CliArgumentError(
      "Name the tasks to list with --workspace, --session, --project or --in-project.",
    );
  return scope;
};

export const readList = (tokens: readonly string[]) => {
  const parsed = parse(tokens, [
    "--after",
    "--as",
    "--in-project",
    "--label",
    "--limit",
    "--path",
    "--project",
    "--session",
    "--state",
    "--workspace",
  ]);
  const { options, positionals } = parsed;
  requirePositionals(positionals, 0);
  const after = options.get("--after");
  const path = options.get("--path");
  return Effect.succeed({
    ...agentOf(options),
    parameters: {
      ...(after === undefined ? {} : { afterCursor: readCursor(after) }),
      ...labelsOf(options),
      limit: readPageSize(options.get("--limit")),
      ...(path === undefined ? {} : { path }),
      ...readState(options.get("--state")),
      ...readListScope(options),
    },
  });
};

/** A page of a thread's messages: `--after` and `--limit`, as `board show` and `board tasks show` both take them. */
const readMessagePage = (options: ParsedOptions["options"]) => {
  const after = options.get("--after");
  const limit = options.get("--limit");
  return {
    ...(after === undefined ? {} : { afterCursor: readCursor(after) }),
    ...(limit === undefined
      ? {}
      : { limit: readPageSize(limit, MAX_BOARD_THREAD_MESSAGES) }),
  };
};

export const readShow = (tokens: readonly string[]) => {
  const { options, positionals } = parse(tokens, [
    "--after",
    "--as",
    "--limit",
  ]);
  requirePositionals(positionals, 1);
  return Effect.succeed({
    ...agentOf(options),
    parameters: { ...readMessagePage(options), taskId: positionals[0] ?? "" },
  });
};

/** `read <path>`: the threads under a path, newest activity first. */
export const readPathRead = (tokens: readonly string[]) => {
  const { options, positionals } = parse(tokens, [
    "--after",
    "--as",
    "--limit",
    "--workspace",
  ]);
  requirePositionals(positionals, 1);
  const after = options.get("--after");
  const limit = options.get("--limit");
  return Effect.succeed({
    ...(after === undefined ? {} : { afterCursor: readCursor(after) }),
    ...agentOf(options),
    ...(limit === undefined
      ? {}
      : { limit: readPageSize(limit, MAX_BOARD_THREAD_PAGE_SIZE) }),
    path: positionals[0] ?? "",
    workspaceId: requireOption(options, "--workspace"),
  });
};

/** `show <thread-id>`: one thread with its messages in order. */
export const readThreadShow = (tokens: readonly string[]) => {
  const { options, positionals } = parse(tokens, [
    "--after",
    "--as",
    "--limit",
  ]);
  requirePositionals(positionals, 1);
  return Effect.succeed({
    ...agentOf(options),
    ...readMessagePage(options),
    threadId: positionals[0] ?? "",
  });
};
