import { Buffer } from "node:buffer";

import {
  liveTerminalWriteParametersSchema,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  requirePositionals,
} from "../command-line/index.js";

import {
  readTerminalColumns,
  readTerminalControllerFence,
  readTerminalExpectedRevision,
  readTerminalGeneration,
  readTerminalInputSequence,
  readTerminalLeaseDuration,
  readTerminalRows,
  terminalControllerFenceOptionNames,
} from "./arguments.js";
import { terminalInputBytes, UnknownKeyError } from "./keys/index.js";
import { writeTerminalResult } from "./output/index.js";

const optionNames = (...additional: readonly string[]): ReadonlySet<string> =>
  new Set([...terminalControllerFenceOptionNames, ...additional]);

const typedInputBytes = (options: ReadonlyMap<string, string>) => {
  try {
    return terminalInputBytes(
      [...options].filter(([name]) => name === "--text" || name === "--keys"),
    );
  } catch (error) {
    throw error instanceof UnknownKeyError
      ? new CliArgumentError(error.message)
      : error;
  }
};

const commandId = (options: ReadonlyMap<string, string>) => {
  const value = options.get("--command-id");
  return value === undefined ? {} : { commandId: value };
};

const requiredTerminalOption = (
  options: ReadonlyMap<string, string>,
): string => {
  const terminalId = options.get("--terminal");
  if (terminalId === undefined)
    throw new CliArgumentError("Option '--terminal' is required.");
  return terminalId;
};

const requiredTerminalId = (positionals: readonly string[]): string => {
  const terminalId = positionals[0];
  if (terminalId === undefined) {
    throw new CliArgumentError("The terminal identifier is missing.");
  }
  return terminalId;
};

/** `maia terminal controller request show <request-id> --terminal <terminal-id>`. */
export const runControllerRequestShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--terminal", "--terminal-generation"]),
    );
    requirePositionals(parsed.positionals, 1);
    const terminalId = requiredTerminalOption(parsed.options);
    const controllerRequestId = parsed.positionals[0];
    if (controllerRequestId === undefined) {
      throw new CliArgumentError(
        "The controller request identifier is missing.",
      );
    }
    const result = yield* context.dependencies.showTerminalControllerRequest({
      controllerRequestId,
      terminalGeneration: readTerminalGeneration(parsed),
      terminalId,
    });
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.controller.request.show",
      result: value,
    }));
  });

/** `maia terminal controller request create --terminal <terminal-id>`. */
export const runControllerRequestCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set([
        "--command-id",
        "--lease-ms",
        "--terminal",
        "--terminal-generation",
      ]),
    );
    requirePositionals(parsed.positionals, 0);
    const terminalId = requiredTerminalOption(parsed.options);
    const result = yield* context.dependencies.requestTerminalController({
      ...commandId(parsed.options),
      requestedLeaseDurationMs: readTerminalLeaseDuration(parsed),
      terminalGeneration: readTerminalGeneration(parsed),
      terminalId,
    });
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.controller.request",
      result: value,
    }));
  });

const readControllerAcquireInput = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-revision",
      "--request",
      "--terminal-generation",
    ]),
  );
  requirePositionals(parsed.positionals, 1);
  const terminalId = requiredTerminalId(parsed.positionals);
  const controllerRequestId = parsed.options.get("--request");
  if (controllerRequestId === undefined) {
    throw new CliArgumentError("The controller request identifier is missing.");
  }
  return {
    ...commandId(parsed.options),
    controllerRequestId,
    expectedTerminalRevision: readTerminalExpectedRevision(parsed),
    terminalGeneration: readTerminalGeneration(parsed),
    terminalId,
  };
};

type TerminalWriteScope = Omit<
  Parameters<CommandContext["dependencies"]["writeTerminalInput"]>[0],
  "bytesBase64"
>;

const requireAdmittedTerminalWriteScope = (scope: TerminalWriteScope): void => {
  const admission = liveTerminalWriteParametersSchema.safeParse({
    ...scope,
    bytesBase64: "AA==",
    commandId: scope.commandId ?? "command_terminal_input_validation",
  });
  if (!admission.success) {
    throw new CliArgumentError("The terminal input metadata is invalid.");
  }
};

/** Takes control of a terminal with a granted controller request. */
export const runControllerAcquire = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const result = yield* context.dependencies.acquireTerminalController(
      readControllerAcquireInput(tokens),
    );
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.controller.acquire",
      result: value,
    }));
  });

const parseTerminalWriteOptions = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    optionNames("--input-id", "--input-sequence", "--keys", "--text"),
    new Set(["--input-stdin"]),
  );
  requirePositionals(parsed.positionals, 1);
  const typed = parsed.options.has("--text") || parsed.options.has("--keys");
  if (parsed.flags.has("--input-stdin") === typed) {
    throw new CliArgumentError(
      "Give the input as '--input-stdin' or as '--text' and '--keys', not both.",
    );
  }
  return parsed;
};

const readTerminalWriteScope = (
  parsed: ReturnType<typeof parseTerminalWriteOptions>,
): TerminalWriteScope => {
  const terminalId = requiredTerminalId(parsed.positionals);
  const inputId = parsed.options.get("--input-id");
  if (inputId === undefined) {
    throw new CliArgumentError("Option '--input-id' is required.");
  }
  const scope = {
    ...commandId(parsed.options),
    ...readTerminalControllerFence(parsed, terminalId),
    inputId,
    inputSequence: readTerminalInputSequence(parsed),
  };
  requireAdmittedTerminalWriteScope(scope);
  return scope;
};

/** `maia terminal controller release <terminal-id>`. */
export const runControllerRelease = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, optionNames());
    requirePositionals(parsed.positionals, 1);
    const terminalId = requiredTerminalId(parsed.positionals);
    const result = yield* context.dependencies.releaseTerminalController({
      ...commandId(parsed.options),
      ...readTerminalControllerFence(parsed, terminalId),
    });
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.controller.release",
      result: value,
    }));
  });

const readTerminalInput = (
  context: CommandContext,
): Effect.Effect<string, CliArgumentError> => {
  if (context.io.stdin === undefined) {
    throw new CliArgumentError("Terminal input requires standard input.");
  }
  return context.io.stdin({
    label: "terminal input",
    maxBytes: MAX_TERMINAL_INPUT_CHUNK_BYTES,
    maxChunks: 1024,
  });
};

/**
 * `maia terminal input write <terminal-id> (--input-stdin | [--text <text>]
 * [--keys "<name> ..."])`. Typed input is the text, then the named keys.
 */
export const runTerminalInputWrite = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseTerminalWriteOptions(tokens);
    const scope = readTerminalWriteScope(parsed);
    const bytes = parsed.flags.has("--input-stdin")
      ? Buffer.from(yield* readTerminalInput(context), "utf8")
      : typedInputBytes(parsed.options);
    if (bytes.length === 0) {
      throw new CliArgumentError("Terminal input must not be empty.");
    }
    if (bytes.length > MAX_TERMINAL_INPUT_CHUNK_BYTES) {
      throw new CliArgumentError(
        `Terminal input must be at most ${String(MAX_TERMINAL_INPUT_CHUNK_BYTES)} bytes.`,
      );
    }
    const result = yield* context.dependencies.writeTerminalInput({
      ...scope,
      bytesBase64: bytes.toString("base64"),
    });
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.input.write",
      result: value,
    }));
  });

const readTerminalSignalInput = (
  tokens: readonly string[],
): Parameters<CommandContext["dependencies"]["signalTerminal"]>[0] => {
  const parsed = parseOptions(tokens, optionNames("--signal"));
  requirePositionals(parsed.positionals, 1);
  const terminalId = requiredTerminalId(parsed.positionals);
  const signal = parsed.options.get("--signal");
  if (signal !== "hangup" && signal !== "interrupt" && signal !== "terminate") {
    throw new CliArgumentError(
      "Option '--signal' must be hangup, interrupt, or terminate.",
    );
  }
  return {
    ...commandId(parsed.options),
    ...readTerminalControllerFence(parsed, terminalId),
    signal,
  };
};

export const runTerminalResize = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, optionNames("--columns", "--rows"));
    requirePositionals(parsed.positionals, 1);
    const terminalId = requiredTerminalId(parsed.positionals);
    const result = yield* context.dependencies.resizeTerminal({
      ...commandId(parsed.options),
      ...readTerminalControllerFence(parsed, terminalId),
      columns: readTerminalColumns(parsed.options.get("--columns")),
      rows: readTerminalRows(parsed.options.get("--rows")),
    });
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.resize",
      result: value,
    }));
  });

export const runTerminalSignal = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const result = yield* context.dependencies.signalTerminal(
      readTerminalSignalInput(tokens),
    );
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.signal",
      result: value,
    }));
  });

export const runTerminalClose = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, optionNames());
    requirePositionals(parsed.positionals, 1);
    const terminalId = requiredTerminalId(parsed.positionals);
    const result = yield* context.dependencies.closeTerminal({
      ...commandId(parsed.options),
      ...readTerminalControllerFence(parsed, terminalId),
    });
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.close",
      result: value,
    }));
  });
