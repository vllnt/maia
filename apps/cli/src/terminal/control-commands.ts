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
  writeNodeResult,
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

const optionNames = (...additional: readonly string[]): ReadonlySet<string> =>
  new Set([...terminalControllerFenceOptionNames, ...additional]);

const commandId = (options: ReadonlyMap<string, string>) => {
  const value = options.get("--command-id");
  return value === undefined ? {} : { commandId: value };
};

const requiredTerminalId = (positionals: readonly string[]): string => {
  const terminalId = positionals[0];
  if (terminalId === undefined) {
    throw new CliArgumentError("The terminal identifier is missing.");
  }
  return terminalId;
};

const runControllerRequestShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--terminal-generation"]));
    requirePositionals(
      parsed.positionals,
      2,
      "maia terminal controller request show",
    );
    const terminalId = requiredTerminalId(parsed.positionals);
    const controllerRequestId = parsed.positionals[1];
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
    return writeNodeResult(result, context, (value) => ({
      command: "terminal.controller.request.show",
      result: value,
    }));
  });

const runControllerRequest = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    if (tokens[0] === "show")
      return yield* runControllerRequestShow(tokens.slice(1), context);
    const parsed = parseOptions(
      tokens,
      new Set(["--command-id", "--lease-ms", "--terminal-generation"]),
    );
    requirePositionals(
      parsed.positionals,
      1,
      "maia terminal controller request",
    );
    const terminalId = requiredTerminalId(parsed.positionals);
    const result = yield* context.dependencies.requestTerminalController({
      ...commandId(parsed.options),
      requestedLeaseDurationMs: readTerminalLeaseDuration(parsed),
      terminalGeneration: readTerminalGeneration(parsed),
      terminalId,
    });
    return writeNodeResult(result, context, (value) => ({
      command: "terminal.controller.request",
      result: value,
    }));
  });

const readControllerAcquireInput = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--terminal-generation"]),
  );
  requirePositionals(parsed.positionals, 2, "maia terminal controller acquire");
  const terminalId = requiredTerminalId(parsed.positionals);
  const controllerRequestId = parsed.positionals[1];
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

const runControllerAcquire = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const result = yield* context.dependencies.acquireTerminalController(
      readControllerAcquireInput(tokens),
    );
    return writeNodeResult(result, context, (value) => ({
      command: "terminal.controller.acquire",
      result: value,
    }));
  });

const parseTerminalWriteOptions = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    optionNames("--input-id", "--input-sequence"),
    new Set(["--input-stdin"]),
  );
  requirePositionals(parsed.positionals, 1, "maia terminal input write");
  if (!parsed.flags.has("--input-stdin")) {
    throw new CliArgumentError("Option '--input-stdin' is required.");
  }
  return parsed;
};

const readTerminalWriteScope = (
  tokens: readonly string[],
): TerminalWriteScope => {
  const parsed = parseTerminalWriteOptions(tokens);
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

const runControllerRelease = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, optionNames());
    requirePositionals(
      parsed.positionals,
      1,
      "maia terminal controller release",
    );
    const terminalId = requiredTerminalId(parsed.positionals);
    const result = yield* context.dependencies.releaseTerminalController({
      ...commandId(parsed.options),
      ...readTerminalControllerFence(parsed, terminalId),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "terminal.controller.release",
      result: value,
    }));
  });

export const runTerminalControllerCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "acquire") return runControllerAcquire(rest, context);
  if (subcommand === "release") return runControllerRelease(rest, context);
  if (subcommand === "request") return runControllerRequest(rest, context);
  throw new CliArgumentError(
    "Usage: maia terminal controller <request|acquire|release>",
  );
};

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

export const runTerminalInputCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const [subcommand, ...rest] = tokens;
    if (subcommand !== "write") {
      throw new CliArgumentError("Usage: maia terminal input write");
    }
    const scope = readTerminalWriteScope(rest);
    const input = yield* readTerminalInput(context);
    if (input.length === 0) {
      throw new CliArgumentError("Terminal input must not be empty.");
    }
    const result = yield* context.dependencies.writeTerminalInput({
      ...scope,
      bytesBase64: Buffer.from(input, "utf8").toString("base64"),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "terminal.input.write",
      result: value,
    }));
  });

const readTerminalSignalInput = (
  tokens: readonly string[],
): Parameters<CommandContext["dependencies"]["signalTerminal"]>[0] => {
  const parsed = parseOptions(tokens, optionNames("--signal"));
  requirePositionals(parsed.positionals, 1, "maia terminal signal");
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
    requirePositionals(parsed.positionals, 1, "maia terminal resize");
    const terminalId = requiredTerminalId(parsed.positionals);
    const result = yield* context.dependencies.resizeTerminal({
      ...commandId(parsed.options),
      ...readTerminalControllerFence(parsed, terminalId),
      columns: readTerminalColumns(parsed.options.get("--columns")),
      rows: readTerminalRows(parsed.options.get("--rows")),
    });
    return writeNodeResult(result, context, (value) => ({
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
    return writeNodeResult(result, context, (value) => ({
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
    requirePositionals(parsed.positionals, 1, "maia terminal close");
    const terminalId = requiredTerminalId(parsed.positionals);
    const result = yield* context.dependencies.closeTerminal({
      ...commandId(parsed.options),
      ...readTerminalControllerFence(parsed, terminalId),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "terminal.close",
      result: value,
    }));
  });
