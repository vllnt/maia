import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import type { CliArgumentError } from "../command-line/input/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
  revisionOrCurrent,
} from "../local-node/index.js";
import { readTextInput } from "../text-input/index.js";

import type { GoalCliDependencies } from "./client.js";
import {
  readGoalClear,
  readGoalList,
  readGoalMark,
  readGoalSet,
  readGoalShow,
  readGoalTransition,
  readGoalUpdate,
} from "./input.js";
import { formatGoalResult, type GoalResult } from "./output/index.js";

/** What the goal leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: GoalCliDependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<GoalResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatGoalResult,
    });

const unavailable = () => Effect.die(new Error("Missing goal client."));

/** The Node's own answer to an update, a clear or a pause of a Session without a goal. */
export const NO_GOAL = {
  code: "resource_not_found",
  message: "The Session has no goal.",
  retryable: false,
} as const;

/**
 * A stale revision is the Node's `storage_conflict`; the goal changed after
 * the revision this command held, so the person reads it again.
 */
const withStaleHint = (
  result: CliNodeResult<GoalResult>,
  sessionId: string,
): CliNodeResult<GoalResult> =>
  !result.ok && result.error.code === "storage_conflict"
    ? {
        ...result,
        error: {
          ...result.error,
          message: `${result.error.message} Run 'maia goal show ${sessionId}' for the current revision, then retry.`,
        },
      }
    : result;

/**
 * The revision an update or a clear replaces: the one the person named, or
 * else the goal's current one; a Session without a goal has none to replace.
 */
const revisionToReplace = (
  show: GoalCliDependencies["showGoal"],
  sessionId: string,
  named: string | undefined,
): CliNodeEffect<string> =>
  revisionOrCurrent(
    named,
    () => show({ sessionId }),
    ({ goal }) =>
      goal === null
        ? { error: NO_GOAL, ok: false }
        : { ok: true, value: goal.revision },
  );

/** `maia goal set <session-id> [--file <path>] [--dod <line>...] [--check <command>...] [--budget-turns <n>] [--command-id <id>]`. */
export const runGoalSet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const set = context.dependencies.setGoal;
    if (set === undefined) return yield* unavailable();
    const { commandId: named, file, ...input } = readGoalSet(tokens);
    const text = yield* readTextInput(file, context.io, "goal");
    const commandId = yield* commandIdentifier(named);
    return write(context)(yield* set({ ...input, commandId, text }));
  });

/** `maia goal show <session-id> [--history <n>]`. */
export const runGoalShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const show = context.dependencies.showGoal;
    if (show === undefined) return yield* unavailable();
    return write(context)(yield* show(readGoalShow(tokens)));
  });

/** `maia goal list --project <project-id> [--state <state>] [--limit <1..50>]`. */
export const runGoalList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const list = context.dependencies.listGoals;
    if (list === undefined) return yield* unavailable();
    return write(context)(yield* list(readGoalList(tokens)));
  });

/**
 * `maia goal update <session-id> [--file <path>] [--dod <line>...] [--check <command>...] [--expected-revision <revision>] [--command-id <id>]`.
 * A new text comes from `--file` or standard input; an update that names
 * `--dod` lines without `--file` keeps the text.
 */
export const runGoalUpdate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { showGoal: show, updateGoal: update } = context.dependencies;
    if (show === undefined || update === undefined) return yield* unavailable();
    const input = readGoalUpdate(tokens);
    const text =
      input.dod !== undefined && input.file === undefined
        ? undefined
        : yield* readTextInput(input.file, context.io, "goal");
    const expected = yield* revisionToReplace(
      show,
      input.sessionId,
      input.revision,
    );
    if (!expected.ok) return write(context)(expected);
    const commandId = yield* commandIdentifier(input.commandId);
    const result = yield* update({
      commandId,
      ...(input.dod === undefined ? {} : { dod: input.dod }),
      expectedRevision: expected.value,
      sessionId: input.sessionId,
      ...(text === undefined ? {} : { text }),
    });
    return write(context)(withStaleHint(result, input.sessionId));
  });

/** `maia goal clear <session-id> [--expected-revision <revision>] [--command-id <id>]`. */
export const runGoalClear = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { clearGoal: clear, showGoal: show } = context.dependencies;
    if (show === undefined || clear === undefined) return yield* unavailable();
    const input = readGoalClear(tokens);
    const expected = yield* revisionToReplace(
      show,
      input.sessionId,
      input.revision,
    );
    if (!expected.ok) return write(context)(expected);
    const commandId = yield* commandIdentifier(input.commandId);
    const result = yield* clear({
      commandId,
      expectedRevision: expected.value,
      sessionId: input.sessionId,
    });
    return write(context)(withStaleHint(result, input.sessionId));
  });

/** `maia goal mark <session-id> <line> --evidence <reference> [--expected-revision <revision>] [--command-id <id>]`. */
export const runGoalMark = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { markGoal: mark, showGoal: show } = context.dependencies;
    if (show === undefined || mark === undefined) return yield* unavailable();
    const { commandId: named, revision, ...input } = readGoalMark(tokens);
    const expected = yield* revisionToReplace(show, input.sessionId, revision);
    if (!expected.ok) return write(context)(expected);
    const commandId = yield* commandIdentifier(named);
    const result = yield* mark({
      ...input,
      commandId,
      expectedRevision: expected.value,
    });
    return write(context)(withStaleHint(result, input.sessionId));
  });

/** `maia goal transition <session-id> <state> [--expected-revision <revision>] [--command-id <id>]`. */
export const runGoalTransition = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { showGoal: show, transitionGoal: transition } = context.dependencies;
    if (show === undefined || transition === undefined)
      return yield* unavailable();
    const { commandId: named, revision, ...input } = readGoalTransition(tokens);
    const expected = yield* revisionToReplace(show, input.sessionId, revision);
    if (!expected.ok) return write(context)(expected);
    const commandId = yield* commandIdentifier(named);
    const result = yield* transition({
      ...input,
      commandId,
      expectedRevision: expected.value,
    });
    return write(context)(withStaleHint(result, input.sessionId));
  });
