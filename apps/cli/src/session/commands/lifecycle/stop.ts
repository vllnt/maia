import type { SessionStopResult } from "@maiaos/sdk";
import { Effect } from "effect";

import { everyNode, everyNodeName } from "../../../address-space/index.js";
import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  exitCodeOf,
  LOCAL_NODE,
  parseOptions,
  requirePositionals,
  writeSuccess,
} from "../../../command-line/index.js";
import type { CliNodeResult } from "../../../local-node/index.js";
import { formatSessionResult, writeSessionResult } from "../../output/index.js";
import {
  cancelChildren,
  type ChildStop,
  readResumeParent,
  reconcileChildren,
  resumeSupervised,
  runSessionSpawn as runSpawn,
  type SupervisionRoute,
} from "../../spawn/index.js";

import {
  parseSessionLifecycle,
  readResumeInput,
  summarizeSessionLifecycle,
  waiterOf,
  waitUntilRunning,
} from "./lifecycle.js";

const summarizeSessionStop = (
  result: SessionStopResult,
  children?: readonly ChildStop[],
) => ({
  command: "session.stop" as const,
  result: {
    ...summarizeSessionLifecycle(result),
    ...(children === undefined ? {} : { children }),
  },
});

/** Writes a result that lists children; the first child's error fails the command. */
const writeChildOutcomes = (
  output: Parameters<typeof formatSessionResult>[0],
  children: readonly ChildStop[],
  context: CommandContext,
): number => {
  const failed = children.find(({ error }) => error !== undefined)?.error;
  writeSuccess(
    output,
    {
      ...context,
      ...(failed === undefined ? {} : { error: failed, ok: false }),
    },
    formatSessionResult,
  );
  return failed === undefined ? 0 : exitCodeOf(failed);
};

/** The Node the command addresses holds the parent; the Nodes of its subtree are this machine's and the registered ones, by name. */
const supervisionRoute = (
  context: CommandContext,
  names: readonly string[] = [],
): SupervisionRoute => ({
  bindNode: (name) =>
    name === (context.node ?? LOCAL_NODE)
      ? context.dependencies
      : (context.bindNode?.(name) ??
        (name === LOCAL_NODE ? context.dependencies : undefined)),
  names,
  node: context.node ?? LOCAL_NODE,
});

/** The route over every Node this client registered, and the registry's own error as a line when it gave no names. */
const subtreeRoute = (context: CommandContext) =>
  Effect.map(everyNodeName(context), (names) => ({
    route: supervisionRoute(context, names.ok ? names.value : []),
    unread: names.ok ? [] : [{ error: names.error, node: LOCAL_NODE }],
  }));

/**
 * A `stop --children` its Node refused with a conflict asked nothing below
 * the Session. The usual cause is a Session that has stopped already, whose
 * subtree `session reconcile` asks again, so the refusal names that command
 * (D-406).
 * A stop without `--children` comes back as its Node answered it.
 */
const withReconcileHint = (
  result: CliNodeResult<SessionStopResult>,
  { flags, input }: ReturnType<typeof parseSessionLifecycle>,
): CliNodeResult<SessionStopResult> =>
  flags.has("--children") &&
  !result.ok &&
  result.error.code === "storage_conflict"
    ? {
        ...result,
        error: {
          ...result.error,
          message: `${result.error.message} Nothing below it was asked. If it has stopped, run 'maia session reconcile ${input.sessionId}' to stop what runs below it.`,
        },
      }
    : result;

/**
 * Ends a Session's runtime: queued turns fail and in-flight turns settle
 * unknown. With `--children`, once the Session has stopped and so spawns no
 * more, every Session below it that has not ended stops too: its children,
 * theirs, and on down, on every Node and a never-started one included
 * (D-375, D-389). A Node that gives no answer fails the command and the
 * result shows its error; the Node that holds a Session's parent marks it
 * orphaned when its own Node gives no answer by the fleet ask deadline, never
 * counting it as stopped (D-SPAWN). The result names a Session that refuses
 * its stop with its Node's code, and the walk still asks that Node's other
 * Sessions. A stop the Session's own Node refuses asks nothing below it: a
 * Session that has stopped already takes `session reconcile`, which the
 * refusal names.
 */
export const runSessionStop = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const stop = parseSessionLifecycle(tokens, new Set(["--children"]));
    const { flags, input } = stop;
    const { stopSession } = context.dependencies;
    if (stopSession === undefined)
      throw new CliArgumentError("Session stop is unavailable.");
    const result = withReconcileHint(yield* stopSession(input), stop);
    if (!flags.has("--children") || !result.ok)
      return writeSessionResult(result, context, (value) =>
        summarizeSessionStop(value),
      );
    const { route, unread } = yield* subtreeRoute(context);
    const children = [
      ...unread,
      ...(yield* cancelChildren(route, input.sessionId)),
    ];
    return writeChildOutcomes(
      summarizeSessionStop(result.value, children),
      children,
      context,
    );
  });

/** The calls a resume makes, refused before any request when one is missing. */
const resumeCalls = (context: CommandContext, wait: boolean) => {
  const { resumeSession, showSession } = context.dependencies;
  if (resumeSession === undefined)
    throw new CliArgumentError("Session resume is unavailable.");
  return {
    calls: {
      claim: (child: Parameters<typeof readResumeParent>[2]) =>
        readResumeParent(everyNode(context), context.node ?? LOCAL_NODE, child),
      resumeSession,
      showSession,
    },
    waiter: waiterOf(context, wait, "resume"),
  };
};

/**
 * Relaunches a stopped or failed Session, on its recorded thread when it has
 * one. A child carries its parent's children on the other Nodes, read fresh:
 * it counts against the parent's concurrency cap again (D-336). A child its
 * parent's Node marks orphaned waits for `session reconcile` (D-SPAWN).
 * It returns once the Session runs or stops, as `session start` does;
 * `--no-wait` returns while it still recovers.
 */
export const runSessionResume = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { deadlineMilliseconds, input, wait } = readResumeInput(tokens);
    const { calls, waiter } = resumeCalls(context, wait);
    const result = yield* resumeSupervised(everyNode(context), calls, input);
    if (waiter === undefined || !result.ok)
      return writeSessionResult(result, context, (value) => ({
        command: "session.resume",
        result: summarizeSessionLifecycle(value),
      }));
    return yield* waitUntilRunning(result.value, context, {
      deadlineMilliseconds,
      waiter,
    });
  });

/**
 * `maia session reconcile <parent-session-id>`: once the Node of an orphan
 * below the parent, at any depth (D-389), answers again, reads the orphan's
 * real state there, applies the pending cancel and clears the orphan mark on
 * the Node that holds its own parent, with a receipt (D-236). An orphan whose
 * Node is still silent stays orphaned and fails the command. Below a parent
 * that has ended it asks every Node again and stops what still runs there
 * (D-405),
 * orphan or not: a Session that refuses, or whose Node gives no answer, is
 * named and fails the command, and one that had ended gets no second stop.
 */
export const runSessionReconcile = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { positionals } = parseOptions(tokens, new Set());
    requirePositionals(positionals, 1);
    const sessionId = positionals[0] ?? "";
    const { route, unread } = yield* subtreeRoute(context);
    const result = yield* reconcileChildren(route, sessionId);
    const output = (children: readonly ChildStop[]) => ({
      command: "session.reconcile" as const,
      result: { children, sessionId },
    });
    if (!result.ok) return writeSessionResult(result, context, output);
    const children = [...unread, ...result.value];
    return writeChildOutcomes(output(children), children, context);
  });

/** `maia session spawn`, given the read of every Node that counts the parent's children for the spawn caps (D-320). */
export const runSessionSpawn = (
  tokens: readonly string[],
  context: CommandContext,
) => runSpawn(tokens, { ...context, everyNode: everyNode(context) });
