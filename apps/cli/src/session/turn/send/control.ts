import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readRevisionOption,
  requirePositionals,
  writeNodeResult,
} from "../../../command-line/index.js";
import { formatTurnMutation, summarizeTurnMutation } from "../output/index.js";

import { readTurnPrompt } from "./send.js";

type TurnMutationArguments = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly turnId: string;
};

type RevisionOption =
  "--expected-session-revision" | "--expected-turn-revision";

/**
 * One turn and the revision the mutation compares; the option names which
 * revision. A mutation that reads new text requires `--prompt-stdin`.
 */
const parseTurnMutationArguments = (
  tokens: readonly string[],
  revisionOption: RevisionOption,
  readsPrompt = false,
): TurnMutationArguments => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", revisionOption]),
    new Set(readsPrompt ? ["--prompt-stdin"] : []),
  );
  requirePositionals(parsed.positionals, 1);
  const [turnId] = parsed.positionals;
  if (turnId === undefined) {
    throw new CliArgumentError("The turn identifier is missing.");
  }
  if (readsPrompt && !parsed.flags.has("--prompt-stdin"))
    throw new CliArgumentError("Option '--prompt-stdin' is required.");
  const commandId = parsed.options.get("--command-id");
  return {
    expectedRevision: readRevisionOption(
      parsed.options.get(revisionOption),
      revisionOption,
    ),
    turnId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

/** `maia session turn interrupt <turn-id>`: it takes the Session's revision. */
export const runTurnInterrupt = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnMutationArguments(
      tokens,
      "--expected-session-revision",
    );
    const result = yield* context.dependencies.interruptTurn(input);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.interrupt" as const,
        result: summarizeTurnMutation(value),
      }),
      toText: formatTurnMutation,
    });
  });

/**
 * `maia session turn cancel <turn-id>`: withdraws a queued turn at the turn's
 * own revision. When a turn started first, the outcome reads
 * `already_dispatched` and the turn keeps running; the exit code stays 0
 * because the Node answered.
 */
export const runTurnCancel = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnMutationArguments(
      tokens,
      "--expected-turn-revision",
    );
    const { cancelTurn } = context.dependencies;
    if (cancelTurn === undefined)
      throw new CliArgumentError("Turn cancel is unavailable.");
    const result = yield* cancelTurn(input);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.cancel" as const,
        result: { ...summarizeTurnMutation(value), outcome: value.outcome },
      }),
      toText: formatTurnMutation,
    });
  });

/**
 * `maia session turn queue promote <turn-id>`: sends a queued turn now, as
 * `session turn send --now` sends a new one. When the turn left the queue
 * first, the outcome reads `already_dispatched` and nothing changes; the exit
 * code stays 0 because the Node answered.
 */
export const runTurnQueuePromote = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnMutationArguments(
      tokens,
      "--expected-turn-revision",
    );
    const { promoteQueuedTurn } = context.dependencies;
    if (promoteQueuedTurn === undefined)
      throw new CliArgumentError("Turn promote is unavailable.");
    const result = yield* promoteQueuedTurn(input);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.queue.promote" as const,
        result: { ...summarizeTurnMutation(value), outcome: value.outcome },
      }),
      toText: formatTurnMutation,
    });
  });

/**
 * `maia session turn queue edit <turn-id> --prompt-stdin`: replaces the text
 * of a queued turn at the turn's own revision. The turn keeps its place and
 * its attachments. A turn that left the queue refuses with `turn_not_queued`.
 */
export const runTurnQueueEdit = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const edit = parseTurnMutationArguments(
      tokens,
      "--expected-turn-revision",
      true,
    );
    const { editQueuedTurn } = context.dependencies;
    if (editQueuedTurn === undefined)
      throw new CliArgumentError("Turn edit is unavailable.");
    const prompt = yield* readTurnPrompt(context);
    const result = yield* editQueuedTurn({ ...edit, prompt });
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.queue.edit" as const,
        result: summarizeTurnMutation(value),
      }),
      toText: formatTurnMutation,
    });
  });
