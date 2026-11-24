import {
  type BoardTaskClaimParameters,
  type BoardTaskState,
  MAX_BOARD_LEASE_SECONDS,
  MAX_BOARD_THREAD_MESSAGES,
  MAX_BOARD_THREAD_PAGE_SIZE,
  MIN_BOARD_LEASE_SECONDS,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import type { CliIo } from "../command-line/emit/index.js";
import {
  CliArgumentError,
  LABEL_OPTION,
  type ParsedOptions,
  parseOptionsWith,
  readCursor,
  readDuration,
  readExpectedRevision,
  readLabels,
  readPageSize,
  requireOneLabelPerOption,
  requirePositionals,
} from "../command-line/input/index.js";
import { commandIdentifier } from "../local-node/index.js";

/** Every change names its command and may name the agent acting for the principal. */
const CHANGE_OPTIONS = ["--as", "--command-id"] as const;

/**
 * The options and positionals of one leaf. As elsewhere in the CLI, a `--`
 * ends the options and the tokens after it are positional, so
 * `maia board post dev -- "--- notes"` posts a text that starts with `--`.
 */
const parse = (
  tokens: readonly string[],
  allowed: readonly string[],
  flags: readonly string[] = [],
): ParsedOptions => {
  const end = tokens.indexOf("--");
  const head = end === -1 ? tokens : tokens.slice(0, end);
  requireOneLabelPerOption(head);
  const parsed = parseOptionsWith(head, {
    allowed: new Set(allowed),
    allowedFlags: new Set(flags),
    repeatable: LABEL_OPTION,
  });
  return end === -1
    ? parsed
    : {
        ...parsed,
        positionals: [...parsed.positionals, ...tokens.slice(end + 1)],
      };
};

const requireOption = (options: ParsedOptions["options"], name: string) => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

/** `--label key=value`, repeated, as the board's ordered label list. */
const labelsOf = (options: ParsedOptions["options"]) => {
  const { labels } = readLabels(options.get("--label"));
  return labels === undefined
    ? {}
    : {
        labels: Object.entries(labels).map(([key, value]) => ({ key, value })),
      };
};

const leaseOf = (options: ParsedOptions["options"]) => {
  const lease = options.get("--lease");
  return lease === undefined
    ? {}
    : {
        leaseSeconds: readDuration(lease, "--lease", {
          max: MAX_BOARD_LEASE_SECONDS,
          min: MIN_BOARD_LEASE_SECONDS,
        }),
      };
};

const agentOf = (options: ParsedOptions["options"]) => {
  const as = options.get("--as");
  return as === undefined ? {} : { as };
};

/** The parsed change with its command ID first: the caller's, or a fresh one. */
const change = <TInput extends object>(
  options: ParsedOptions["options"],
  input: TInput,
) =>
  Effect.map(commandIdentifier(options.get("--command-id")), (commandId) => ({
    commandId,
    ...agentOf(options),
    ...input,
  }));

/** `create`: no positional yet; a thread id may become one later. */
export const readCreate = (tokens: readonly string[]) => {
  const parsed = parse(tokens, [
    ...CHANGE_OPTIONS,
    "--label",
    "--path",
    "--text",
    "--workspace",
  ]);
  requirePositionals(parsed.positionals, 0);
  return change(parsed.options, {
    ...labelsOf(parsed.options),
    path: requireOption(parsed.options, "--path"),
    text: requireOption(parsed.options, "--text"),
    workspaceId: requireOption(parsed.options, "--workspace"),
  });
};

/** A task's first revision is 1, and the Node's schema refuses 0; the CLI refuses it first, in its own words, before it reads a token or sends a request. */
const readTaskRevision = (options: ParsedOptions["options"]): string => {
  const value = options.get("--expected-revision");
  if (value !== undefined && !/^[1-9]\d*$/u.test(value))
    throw new CliArgumentError(
      "Option '--expected-revision' must be a positive signed 64-bit integer.",
    );
  return readExpectedRevision(value);
};

const CLAIM_OPTIONS = [
  ...CHANGE_OPTIONS,
  "--expected-revision",
  "--label",
  "--lease",
  "--path",
  "--workspace",
] as const;

/** One task by id at its revision, or the oldest ready task under a path. */
export const readClaim = (
  tokens: readonly string[],
): Effect.Effect<BoardTaskClaimParameters, never, Crypto.Crypto> => {
  const { options, positionals } = parse(tokens, CLAIM_OPTIONS);
  if (positionals.length > 1) requirePositionals(positionals, 1);
  const taskId = positionals[0];
  if (taskId === undefined && options.has("--expected-revision"))
    throw new CliArgumentError(
      "Option '--expected-revision' goes with a task id; the oldest ready task under a path is claimed at its current revision.",
    );
  if (taskId === undefined)
    return change(options, {
      ...labelsOf(options),
      ...leaseOf(options),
      path: requireOption(options, "--path"),
      workspaceId: requireOption(options, "--workspace"),
    });
  if (["--label", "--path", "--workspace"].some((name) => options.has(name)))
    throw new CliArgumentError(
      "Claim one task by id, or the oldest ready task with --workspace and --path, not both.",
    );
  return change(options, {
    expectedRevision: readTaskRevision(options),
    ...leaseOf(options),
    taskId,
  });
};

const CLAIM_TOKEN_STDIN = "--claim-token-stdin";

/** A claim token is 43 characters; the bound leaves room for a line break and no more. */
const CLAIM_TOKEN_INPUT = {
  label: "claim token",
  maxBytes: 128,
  maxChunks: 8,
} as const;

/** The claim token arrives on standard input, never in the arguments a process list or shell history keeps. */
const readClaimToken = (
  flags: ReadonlySet<string>,
  stdin: CliIo["stdin"],
): Effect.Effect<string, CliArgumentError> => {
  if (!flags.has(CLAIM_TOKEN_STDIN))
    return Effect.fail(
      new CliArgumentError(`Option '${CLAIM_TOKEN_STDIN}' is required.`),
    );
  if (stdin === undefined)
    return Effect.fail(new CliArgumentError("Standard input is unavailable."));
  return Effect.map(stdin(CLAIM_TOKEN_INPUT), (token) => token.trim());
};

/** The options one settle leaf adds, and what it reads from them. */
type HeldLeaf<TInput> = {
  readonly options: readonly string[];
  readonly read: (options: ParsedOptions["options"]) => TInput;
};

/**
 * A settle of a held claim: the CLI checks the task id and revision before it
 * reads the token from standard input, and the SDK checks the rest after;
 * `leaf` adds what the leaf itself takes.
 */
const readHeld = <TInput extends object>(
  tokens: readonly string[],
  stdin: CliIo["stdin"],
  leaf: HeldLeaf<TInput>,
) => {
  const parsed = parse(
    tokens,
    [...CHANGE_OPTIONS, "--expected-revision", ...leaf.options],
    [CLAIM_TOKEN_STDIN],
  );
  requirePositionals(parsed.positionals, 1);
  const held = {
    expectedRevision: readTaskRevision(parsed.options),
    taskId: parsed.positionals[0] ?? "",
    ...leaf.read(parsed.options),
  };
  return Effect.flatMap(readClaimToken(parsed.flags, stdin), (claimToken) =>
    change(parsed.options, { claimToken, ...held }),
  );
};

export const readRenew = (tokens: readonly string[], stdin: CliIo["stdin"]) =>
  readHeld(tokens, stdin, { options: ["--lease"], read: leaseOf });

export const readRelease = (tokens: readonly string[], stdin: CliIo["stdin"]) =>
  readHeld(tokens, stdin, { options: [], read: () => ({}) });

export const readComplete = (
  tokens: readonly string[],
  stdin: CliIo["stdin"],
) =>
  readHeld(tokens, stdin, {
    options: ["--result"],
    read: (options) => {
      const result = options.get("--result");
      return result === undefined ? {} : { result };
    },
  });

export const readFail = (tokens: readonly string[], stdin: CliIo["stdin"]) =>
  readHeld(tokens, stdin, {
    options: ["--reason"],
    read: (options) => ({ reason: requireOption(options, "--reason") }),
  });

/** `cancel` and `reopen`: a task id at its revision. */
export const readTaskChange = (tokens: readonly string[]) => {
  const parsed = parse(tokens, [...CHANGE_OPTIONS, "--expected-revision"]);
  requirePositionals(parsed.positionals, 1);
  return change(parsed.options, {
    expectedRevision: readTaskRevision(parsed.options),
    taskId: parsed.positionals[0] ?? "",
  });
};

const STATES: ReadonlySet<string> = new Set<BoardTaskState>([
  "blocked",
  "cancelled",
  "claimed",
  "completed",
  "failed",
  "ready",
  "waiting",
]);

const isState = (value: string): value is BoardTaskState => STATES.has(value);

const readState = (value: string | undefined) => {
  if (value === undefined) return {};
  if (!isState(value))
    throw new CliArgumentError(
      "Option '--state' must be waiting, ready, claimed, blocked, completed, failed or cancelled.",
    );
  return { state: value };
};

/** A read names no agent to the Node; the CLI echoes `--as` back as the acting agent, which adds no access. */
export type BoardRead<TParameters> = {
  readonly as?: string;
  readonly parameters: TParameters;
};

/** `--workspace`, `--session` and `--project` scope a task list; given together, they intersect. */
const LIST_SCOPES = [
  ["--workspace", "workspaceId"],
  ["--session", "sessionId"],
  ["--project", "projectId"],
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
      "Name the tasks to list with --workspace, --session or --project.",
    );
  return scope;
};

export const readList = (tokens: readonly string[]) => {
  const parsed = parse(tokens, [
    "--after",
    "--as",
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

/** `post <path> <text>`: a new thread, never a task. */
export const readPost = (tokens: readonly string[]) => {
  const parsed = parse(tokens, [...CHANGE_OPTIONS, "--label", "--workspace"]);
  requirePositionals(parsed.positionals, 2);
  const [path = "", text = ""] = parsed.positionals;
  return change(parsed.options, {
    ...labelsOf(parsed.options),
    path,
    text,
    workspaceId: requireOption(parsed.options, "--workspace"),
  });
};

/** `reply <thread-id> <text>`: a message in a thread, a task's thread included. */
export const readReply = (tokens: readonly string[]) => {
  const parsed = parse(tokens, [...CHANGE_OPTIONS, "--label"]);
  requirePositionals(parsed.positionals, 2);
  const [threadId = "", text = ""] = parsed.positionals;
  return change(parsed.options, {
    ...labelsOf(parsed.options),
    text,
    threadId,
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
