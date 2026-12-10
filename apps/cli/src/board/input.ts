import {
  BOARD_TASK_PRIORITIES,
  type BoardTaskClaimParameters,
  type BoardTaskPriority,
  type BoardTaskState,
  type BoardTaskUpdateParameters,
  MAX_BOARD_LEASE_SECONDS,
  MAX_BOARD_THREAD_MESSAGES,
  MAX_BOARD_THREAD_PAGE_SIZE,
  MIN_BOARD_LEASE_SECONDS,
} from "@maiaos/sdk";
import type { SecureRandom } from "effect/crypto/SecureRandom";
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

import { readPlanTasks } from "./plan.js";

/** Every change names its command and may name the agent acting for the principal. */
const CHANGE_OPTIONS = ["--as", "--command-id"] as const;
/** `--label` and `--needs` repeat; the parser joins repeats with commas. */
const REPEATABLE: ReadonlySet<string> = new Set([...LABEL_OPTION, "--needs"]);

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
    repeatable: REPEATABLE,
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

/** `--needs <task-id>`, repeated: the tasks to wait on, in order; the protocol schema checks each id. */
const needsOf = (options: ParsedOptions["options"]) => {
  const needs = options.get("--needs");
  return needs === undefined ? {} : { needs: needs.split(",") };
};

const PRIORITIES: ReadonlySet<string> = new Set(BOARD_TASK_PRIORITIES);

const isPriority = (value: string): value is BoardTaskPriority =>
  PRIORITIES.has(value);

/** `--priority urgent|high|normal|low`; a task without one is normal. */
const priorityOf = (options: ParsedOptions["options"]) => {
  const priority = options.get("--priority");
  if (priority === undefined) return {};
  if (!isPriority(priority))
    throw new CliArgumentError(
      `Option '--priority' must be ${BOARD_TASK_PRIORITIES.join(", ")}.`,
    );
  return { priority };
};

const CREATE_OPTIONS = [
  ...CHANGE_OPTIONS,
  "--label",
  "--needs",
  "--path",
  "--priority",
  "--text",
  "--workspace",
] as const;
/** `--triage` files the task for a person to accept before anyone claims it. */
const CREATE_FLAGS = ["--triage"] as const;

/** `create --path <path> --text <text>`: a new task from text; no positional. */
export const readCreate = (tokens: readonly string[]) => {
  const parsed = parse(tokens, CREATE_OPTIONS, CREATE_FLAGS);
  requirePositionals(parsed.positionals, 0);
  return change(parsed.options, {
    ...labelsOf(parsed.options),
    ...needsOf(parsed.options),
    path: requireOption(parsed.options, "--path"),
    ...priorityOf(parsed.options),
    text: requireOption(parsed.options, "--text"),
    ...(parsed.flags.has("--triage") ? { triage: true as const } : {}),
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

/** Whether `create` names a thread: its one positional, where the text form takes none. */
export const createsFromThread = (tokens: readonly string[]): boolean =>
  parse(tokens, CREATE_OPTIONS, CREATE_FLAGS).positionals.length > 0;

/** `create <thread-id>`: the thread becomes a task; its root keeps its path, text and labels. */
export const readPromote = (tokens: readonly string[]) => {
  const parsed = parse(tokens, CREATE_OPTIONS, CREATE_FLAGS);
  requirePositionals(parsed.positionals, 1);
  if (["--label", "--path", "--text"].some((name) => parsed.options.has(name)))
    throw new CliArgumentError(
      "A thread keeps its path, text and labels: give its id, or --path and --text for a new task, not both.",
    );
  if (parsed.options.has("--priority") || parsed.flags.has("--triage"))
    throw new CliArgumentError(
      "A thread becomes a ready or waiting task at normal priority: set --priority or --triage on a new task, or update it after.",
    );
  return change(parsed.options, {
    ...needsOf(parsed.options),
    threadId: parsed.positionals[0] ?? "",
    workspaceId: requireOption(parsed.options, "--workspace"),
  });
};

/** Who an assign keeps the task for: an Agent, a person, or the pool. */
const assigneeOf = (parsed: ParsedOptions) => {
  const agent = parsed.options.get("--for");
  const person = parsed.options.get("--person");
  const pool = parsed.flags.has("--pool");
  if (
    [agent !== undefined, person !== undefined, pool].filter(Boolean).length !==
    1
  )
    throw new CliArgumentError(
      "Give one of --for <agent-id>, --person <principal-id> or --pool.",
    );
  if (agent !== undefined) return { assignee: agent };
  return person === undefined
    ? { pool: true as const }
    : { personAssignee: person };
};

/** `assign <task-id> --for <agent-id>` keeps the task for that Agent, `--person` for that person; `--pool` returns it to anyone. */
export const readAssign = (tokens: readonly string[]) => {
  const parsed = parse(
    tokens,
    [...CHANGE_OPTIONS, "--expected-revision", "--for", "--person"],
    ["--pool"],
  );
  requirePositionals(parsed.positionals, 1);
  return change(parsed.options, {
    ...assigneeOf(parsed),
    expectedRevision: readTaskRevision(parsed.options),
    taskId: parsed.positionals[0] ?? "",
  });
};

const MOVES: ReadonlySet<string> = new Set<
  NonNullable<BoardTaskUpdateParameters["state"]>
>(["accepted", "claimed", "in_review"]);

const isMove = (
  value: string,
): value is NonNullable<BoardTaskUpdateParameters["state"]> => MOVES.has(value);

/** `--state accepted|in_review|claimed`: accept a triage or blocked task, or move a held one to review and back. */
const moveOf = (options: ParsedOptions["options"]) => {
  const state = options.get("--state");
  if (state === undefined) return {};
  if (!isMove(state))
    throw new CliArgumentError(
      "Option '--state' must be accepted, in_review or claimed.",
    );
  return { state };
};

/** `update <task-id>`: a person's change to the text, labels, path, priority or state, at least one. */
export const readUpdate = (tokens: readonly string[]) => {
  const parsed = parse(tokens, [
    ...CHANGE_OPTIONS,
    "--expected-revision",
    "--label",
    "--path",
    "--priority",
    "--state",
    "--text",
  ]);
  requirePositionals(parsed.positionals, 1);
  const path = parsed.options.get("--path");
  const text = parsed.options.get("--text");
  const fields = {
    ...labelsOf(parsed.options),
    ...(path === undefined ? {} : { path }),
    ...priorityOf(parsed.options),
    ...moveOf(parsed.options),
    ...(text === undefined ? {} : { text }),
  };
  if (Object.keys(fields).length === 0)
    throw new CliArgumentError(
      "Give at least one of --text, --label, --path, --priority or --state.",
    );
  return change(parsed.options, {
    ...fields,
    expectedRevision: readTaskRevision(parsed.options),
    taskId: parsed.positionals[0] ?? "",
  });
};

/** `needs <task-id> <other-id>...` replaces what the task waits on; `--none` leaves it waiting on none. */
export const readNeedsReplace = (tokens: readonly string[]) => {
  const parsed = parse(
    tokens,
    [...CHANGE_OPTIONS, "--expected-revision"],
    ["--none"],
  );
  const [taskId, ...needs] = parsed.positionals;
  if (taskId === undefined) requirePositionals(parsed.positionals, 1);
  if ((needs.length === 0) === !parsed.flags.has("--none"))
    throw new CliArgumentError(
      "Name the tasks it needs, or --none for no task, not both.",
    );
  return change(parsed.options, {
    expectedRevision: readTaskRevision(parsed.options),
    needs,
    taskId: taskId ?? "",
  });
};

/** `plan <file.json>` or `plan -`: up to 32 tasks under one command id, which a rerun reuses to create none. */
export const readPlan = (tokens: readonly string[], stdin: CliIo["stdin"]) => {
  const parsed = parse(tokens, [...CHANGE_OPTIONS, "--workspace"]);
  requirePositionals(parsed.positionals, 1);
  const workspaceId = requireOption(parsed.options, "--workspace");
  return Effect.flatMap(
    readPlanTasks(parsed.positionals[0] ?? "", stdin),
    (tasks) => change(parsed.options, { tasks, workspaceId }),
  );
};

const CLAIM_OPTIONS = [
  ...CHANGE_OPTIONS,
  "--expected-revision",
  "--label",
  "--lease",
  "--path",
  "--workspace",
] as const;

/** One task by id at its revision, or the next ready task under a path: the highest priority, then the oldest. */
export const readClaim = (
  tokens: readonly string[],
): Effect.Effect<BoardTaskClaimParameters, never, SecureRandom> => {
  const { options, positionals } = parse(tokens, CLAIM_OPTIONS);
  if (positionals.length > 1) requirePositionals(positionals, 1);
  const taskId = positionals[0];
  if (taskId === undefined && options.has("--expected-revision"))
    throw new CliArgumentError(
      "Option '--expected-revision' goes with a task id; the next ready task under a path is claimed at its current revision.",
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
      "Claim one task by id, or the next ready task with --workspace and --path, not both.",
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
