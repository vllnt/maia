import type {
  BoardTaskClaimParameters,
  BoardTaskUpdateParameters,
} from "@maiaos/sdk";
import type { SecureRandom } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { CliIo } from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type ParsedOptions,
  requirePositionals,
} from "../command-line/input/index.js";

import {
  change,
  CHANGE_OPTIONS,
  labelsOf,
  leaseOf,
  needsOf,
  parse,
  priorityOf,
  readTaskRevision,
  requireOption,
} from "./input/index.js";
import { readPlanTasks } from "./plan.js";

export {
  type BoardRead,
  readList,
  readPathRead,
  readShow,
  readThreadShow,
} from "./input/index.js";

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
