import {
  MAX_TURN_INPUT_BYTES,
  type TurnInterruptResult,
  type TurnSendResult,
  type TurnShowResult,
  type TurnTokenUsage,
} from "@maiaos/sdk";

import {
  CliArgumentError,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeNodeResult } from "../command-line/output.js";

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
    new Set(["--command-id", "--expected-revision"]),
    new Set(["--prompt-stdin"]),
  );
  requirePositionals(
    parsed.positionals,
    1,
    "maia turn send <session-id> --prompt-stdin --expected-revision <revision>",
  );
  const sessionId = parsed.positionals[0];
  if (sessionId === undefined) {
    throw new CliArgumentError("The session identifier is missing.");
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

const runTurnSend = async (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const input = parseTurnSendArguments(tokens);
  if (context.io.stdin === undefined) {
    throw new CliArgumentError("Standard input is unavailable.");
  }
  const prompt = await context.io.stdin({
    label: "turn prompt",
    maxBytes: MAX_TURN_INPUT_BYTES,
    maxChunks: 1024,
  });
  const result = await context.dependencies.sendTurn({ ...input, prompt });
  return writeNodeResult(result, context, (value) => ({
    command: "turn.send",
    result: summarizeTurnMutation(value),
  }));
};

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
    new Set(["--command-id", "--expected-revision"]),
  );
  requirePositionals(
    parsed.positionals,
    1,
    "maia turn interrupt <turn-id> --expected-revision <revision>",
  );
  const turnId = parsed.positionals[0];
  if (turnId === undefined) {
    throw new CliArgumentError("The turn identifier is missing.");
  }
  const commandId = parsed.options.get("--command-id");
  return {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    turnId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

const runTurnInterrupt = async (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const input = parseTurnInterruptArguments(tokens);
  const result = await context.dependencies.interruptTurn(input);
  return writeNodeResult(result, context, (value) => ({
    command: "turn.interrupt",
    result: summarizeTurnMutation(value),
  }));
};

type TurnShowArguments = {
  readonly includeContent: boolean;
  readonly turnId: string;
};

const parseTurnShowArguments = (
  tokens: readonly string[],
  json: boolean,
): TurnShowArguments => {
  const parsed = parseOptions(
    tokens,
    new Set(),
    new Set(["--include-content"]),
  );
  requirePositionals(parsed.positionals, 1, "maia turn show <turn-id>");
  const includeContent = parsed.flags.has("--include-content");
  if (includeContent && !json) {
    throw new CliArgumentError(
      "Option '--include-content' requires machine-readable '--json' output.",
    );
  }
  const turnId = parsed.positionals[0];
  if (turnId === undefined) {
    throw new CliArgumentError("The turn identifier is missing.");
  }
  return { includeContent, turnId };
};

type TurnTerminalProjection = {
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
    ? { failureReason: turn.failureReason }
    : {};
};

const projectTurnWithoutContent = (value: TurnShowResult) => ({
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

const runTurnShow = async (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const input = parseTurnShowArguments(tokens, context.json);
  const result = await context.dependencies.showTurn(input.turnId);
  return writeNodeResult(result, context, (value) => ({
    command: "turn.show",
    result: summarizeTurnShow(value, input.includeContent),
  }));
};

export const runTurnCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "interrupt") return runTurnInterrupt(rest, context);
  if (subcommand === "send") return runTurnSend(rest, context);
  if (subcommand === "show") return runTurnShow(rest, context);
  throw new CliArgumentError("Usage: maia turn <interrupt|send|show>");
};
