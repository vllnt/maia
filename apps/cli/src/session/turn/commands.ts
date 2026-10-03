import {
  type FailureDetail,
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_WAIT_IDS,
  type TurnInterruptResult,
  type TurnSendResult,
  type TurnShowResult,
  type TurnTokenUsage,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readDuration,
  readExpectedRevision,
  readRevisionOption,
  requirePositionals,
  writeNodeResult,
} from "../../command-line/index.js";

import type { WaitTurnsInput } from "./client.js";
import type { CliTurnShow, CliTurnWait } from "./output.js";
import {
  formatTurnMutation,
  formatTurnShow,
  formatTurnWait,
  turnWaitExitCode,
} from "./output.js";

const utf8 = new TextEncoder();

const summarizeTurnMutation = (
  result: TurnInterruptResult | TurnSendResult,
) => ({
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.turn.revision,
  sessionId: result.turn.sessionId,
  state: result.turn.state,
  turnId: result.turn.id,
});

type TurnSendArguments = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

const parseTurnSendArguments = (
  tokens: readonly string[],
): TurnSendArguments => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--session"]),
    new Set(["--prompt-stdin"]),
  );
  requirePositionals(parsed.positionals, 0);
  const sessionId = parsed.options.get("--session");
  if (sessionId === undefined) {
    throw new CliArgumentError("Option '--session' is required.");
  }
  if (!parsed.flags.has("--prompt-stdin")) {
    throw new CliArgumentError("Option '--prompt-stdin' is required.");
  }
  const commandId = parsed.options.get("--command-id");
  return {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    sessionId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

/** `maia session turn send --session <session-id>`. */
export const runTurnSend = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnSendArguments(tokens);
    if (context.io.stdin === undefined) {
      throw new CliArgumentError("Standard input is unavailable.");
    }
    const prompt = yield* context.io.stdin({
      label: "turn prompt",
      maxBytes: MAX_TURN_INPUT_BYTES,
      maxChunks: 1024,
    });
    const result = yield* context.dependencies.sendTurn({ ...input, prompt });
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.send" as const,
        result: summarizeTurnMutation(value),
      }),
      toText: formatTurnMutation,
    });
  });

type TurnInterruptArguments = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly turnId: string;
};

const parseTurnInterruptArguments = (
  tokens: readonly string[],
): TurnInterruptArguments => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-session-revision"]),
  );
  requirePositionals(parsed.positionals, 1);
  const turnId = parsed.positionals[0];
  if (turnId === undefined) {
    throw new CliArgumentError("The turn identifier is missing.");
  }
  const commandId = parsed.options.get("--command-id");
  return {
    expectedRevision: readRevisionOption(
      parsed.options.get("--expected-session-revision"),
      "--expected-session-revision",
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
    const input = parseTurnInterruptArguments(tokens);
    const result = yield* context.dependencies.interruptTurn(input);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "turn.interrupt" as const,
        result: summarizeTurnMutation(value),
      }),
      toText: formatTurnMutation,
    });
  });

type TurnShowArguments = {
  readonly includeContent: boolean;
  readonly turnId: string;
};

const parseTurnShowArguments = (
  tokens: readonly string[],
): TurnShowArguments => {
  const parsed = parseOptions(
    tokens,
    new Set(),
    new Set(["--include-content"]),
  );
  requirePositionals(parsed.positionals, 1);
  const includeContent = parsed.flags.has("--include-content");
  const turnId = parsed.positionals[0];
  if (turnId === undefined) {
    throw new CliArgumentError("The turn identifier is missing.");
  }
  return { includeContent, turnId };
};

type TurnTerminalProjection = {
  readonly failure?: FailureDetail;
  readonly failureReason?: string;
  readonly responseBytes?: number;
  readonly tokenUsage?: TurnTokenUsage;
};

const turnTerminalProjection = (
  turn: TurnShowResult["turn"],
): TurnTerminalProjection => {
  if (turn.state === "completed") {
    return {
      responseBytes: utf8.encode(turn.responseText).byteLength,
      ...(turn.tokenUsage === undefined ? {} : { tokenUsage: turn.tokenUsage }),
    };
  }
  return turn.state === "failed" || turn.state === "outcome-unknown"
    ? {
        ...(turn.failure === undefined ? {} : { failure: turn.failure }),
        failureReason: turn.failureReason,
      }
    : {};
};

const projectTurnWithoutContent = (
  value: TurnShowResult,
): CliTurnShow["result"] => ({
  contentIncluded: false as const,
  method: value.method,
  turn: {
    id: value.turn.id,
    inputBytes: utf8.encode(value.turn.input.text).byteLength,
    revision: value.turn.revision,
    sessionId: value.turn.sessionId,
    sessionRevision: value.turn.sessionRevision,
    state: value.turn.state,
    ...turnTerminalProjection(value.turn),
  },
});

const summarizeTurnShow = (value: TurnShowResult, includeContent: boolean) =>
  includeContent
    ? { ...value, contentIncluded: true as const }
    : projectTurnWithoutContent(value);

/** `maia session turn show <turn-id>`: its usage, and its text with `--include-content`. */
export const runTurnShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnShowArguments(tokens);
    const result = yield* context.dependencies.showTurn(input.turnId);
    return writeNodeResult(result, context, {
      toResult: (value): CliTurnShow => ({
        command: "turn.show",
        result: summarizeTurnShow(value, input.includeContent),
      }),
      toText: formatTurnShow,
    });
  });

const DEFAULT_TURN_WAIT_SECONDS = 600;
const MAX_TURN_WAIT_SECONDS = 86_400;

const readWaitTimeoutSeconds = (value: string | undefined): number =>
  value === undefined
    ? DEFAULT_TURN_WAIT_SECONDS
    : readDuration(value, "--timeout", { max: MAX_TURN_WAIT_SECONDS, min: 1 });

const parseTurnWaitArguments = (tokens: readonly string[]): WaitTurnsInput => {
  const parsed = parseOptions(
    tokens,
    new Set(["--timeout"]),
    new Set(["--any"]),
  );
  if (
    parsed.positionals.length === 0 ||
    parsed.positionals.length > MAX_TURN_WAIT_IDS
  )
    throw new CliArgumentError(
      `Wait for 1 to ${String(MAX_TURN_WAIT_IDS)} turns.`,
    );
  return {
    mode: parsed.flags.has("--any") ? "any" : "all",
    timeoutMilliseconds:
      readWaitTimeoutSeconds(parsed.options.get("--timeout")) * 1000,
    turnIds: parsed.positionals,
  };
};

/**
 * Blocks until every (or, with --any, one) listed turn settles or the
 * timeout ends; a failed turn exits non-zero.
 */
export const runTurnWait = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTurnWaitArguments(tokens);
    const { waitTurns } = context.dependencies;
    if (waitTurns === undefined)
      throw new CliArgumentError("Turn wait is unavailable.");
    const result = yield* waitTurns(input);
    const code = writeNodeResult(result, context, {
      toResult: (value): CliTurnWait => ({
        command: "turn.wait",
        result: value,
      }),
      toText: formatTurnWait,
    });
    return result.ok ? turnWaitExitCode(result.value) : code;
  });
