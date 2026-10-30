import type { ProtocolError, TerminalCreateResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  type ParsedOptions,
  parseOptions,
  readCursor,
  readPageSize,
  reportError,
  requirePositionals,
} from "../command-line/index.js";

import { readTerminalColumns, readTerminalRows } from "./arguments.js";
import type { CreateTerminalInput } from "./client.js";
import {
  projectTerminalEventsResult,
  projectTerminalListResult,
  projectTerminalReadResult,
  projectTerminalShowResult,
  terminalOutputAudience,
  writeTerminalResult,
} from "./output/index.js";

type UnavailableTerminalCreateResult = Extract<
  TerminalCreateResult,
  { readonly accepted: false }
>;

/** The Node recorded the Terminal as unavailable: the create failed, by its typed code. */
const unavailableCreateError = ({
  receipt,
  terminal,
}: UnavailableTerminalCreateResult): ProtocolError => ({
  code: terminal.unavailability.code,
  message: `${terminal.id} is unavailable on this ${terminal.unavailability.platform} Node (${terminal.unavailability.code}); receipt ${receipt.receiptId} records it.`,
  retryable: false,
});

const readTerminalEventPageSize = (value: string | undefined): number => {
  if (value === undefined) return 20;
  if (!/^(?:[1-9]|[12]\d|3[0-2])$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 32 for terminal events.",
    );
  }
  return Number(value);
};

const readTerminalChunkPageSize = (value: string | undefined): number => {
  if (value === undefined) return 2;
  if (!/^[1-8]$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 8 for terminal chunks.",
    );
  }
  return Number(value);
};

type TerminalProgramTokens = {
  readonly argv: readonly string[];
  readonly name: string;
};

/** After `--`: the program that runs in place of the shell, then its argv. */
const readProgramTokens = (
  tokens: readonly string[],
): TerminalProgramTokens | undefined => {
  const separator = tokens.indexOf("--");
  if (separator === -1) return undefined;
  const [name, ...argv] = tokens.slice(separator + 1);
  if (name === undefined) {
    throw new CliArgumentError("Name a program after '--'.");
  }
  return { argv, name };
};

const parseTerminalCreate = (
  tokens: readonly string[],
): {
  readonly parsed: ParsedOptions;
  readonly program?: TerminalProgramTokens;
  readonly workspaceId: string;
} => {
  const separator = tokens.indexOf("--");
  const parsed = parseOptions(
    separator === -1 ? tokens : tokens.slice(0, separator),
    new Set(["--columns", "--command-id", "--rows", "--workspace"]),
    new Set(["--interactive"]),
  );
  requirePositionals(parsed.positionals, 0);
  const workspaceId = parsed.options.get("--workspace");
  if (workspaceId === undefined) {
    throw new CliArgumentError("Option '--workspace' is required.");
  }
  const program = readProgramTokens(tokens);
  return { parsed, ...(program === undefined ? {} : { program }), workspaceId };
};

/** A viewport and a program describe an interactive Terminal alone. */
const requireInteractiveForViewportAndProgram = (
  input: ReturnType<typeof parseTerminalCreate>,
): boolean => {
  const interactive = input.parsed.flags.has("--interactive");
  if (
    !interactive &&
    (input.parsed.options.has("--columns") ||
      input.parsed.options.has("--rows") ||
      input.program !== undefined)
  ) {
    throw new CliArgumentError(
      "Options '--columns' and '--rows' and a program after '--' require '--interactive'.",
    );
  }
  return interactive;
};

const makeTerminalCreateInput = (
  input: ReturnType<typeof parseTerminalCreate>,
): CreateTerminalInput => {
  const { parsed, program, workspaceId } = input;
  const interactive = requireInteractiveForViewportAndProgram(input);
  const commandId = parsed.options.get("--command-id");
  return interactive
    ? {
        columns: readTerminalColumns(parsed.options.get("--columns"), 80),
        ...(commandId === undefined ? {} : { commandId }),
        interactive: true,
        ...(program === undefined ? {} : { program }),
        rows: readTerminalRows(parsed.options.get("--rows"), 24),
        workspaceId,
      }
    : {
        ...(commandId === undefined ? {} : { commandId }),
        workspaceId,
      };
};

export const runTerminalCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = makeTerminalCreateInput(parseTerminalCreate(tokens));
    const result = yield* context.dependencies.createTerminal(input);
    if (result.ok && "accepted" in result.value && !result.value.accepted) {
      return reportError(unavailableCreateError(result.value), context);
    }
    return writeTerminalResult(result, context, (value) => ({
      command: "terminal.create",
      result: value,
    }));
  });

const parseTerminalList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--workspace"]),
  );
  requirePositionals(parsed.positionals, 0);
  const workspaceId = parsed.options.get("--workspace");
  if (workspaceId === undefined) {
    throw new CliArgumentError("Option '--workspace' is required.");
  }
  return {
    afterCursor: readCursor(parsed.options.get("--after")),
    limit: readPageSize(parsed.options.get("--limit")),
    workspaceId,
  };
};

export const runTerminalList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const page = parseTerminalList(tokens);
    const { workspaceId } = page;
    const result = yield* context.dependencies.listTerminals(page);
    return writeTerminalResult(result, context, (value) =>
      projectTerminalListResult(
        value,
        workspaceId,
        terminalOutputAudience(context.json),
      ),
    );
  });

export const runTerminalShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1);
    const terminalId = parsed.positionals[0];
    if (terminalId === undefined) {
      throw new CliArgumentError("The terminal identifier is missing.");
    }
    const result = yield* context.dependencies.showTerminal(terminalId);
    return writeTerminalResult(result, context, (value) =>
      projectTerminalShowResult(value, terminalOutputAudience(context.json)),
    );
  });

/** `maia terminal events list --terminal <terminal-id>`. */
export const runTerminalEventsList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after", "--limit", "--terminal"]),
    );
    requirePositionals(parsed.positionals, 0);
    const terminalId = parsed.options.get("--terminal");
    if (terminalId === undefined) {
      throw new CliArgumentError("Option '--terminal' is required.");
    }
    const result = yield* context.dependencies.listTerminalEvents({
      afterTerminalCursor: readCursor(parsed.options.get("--after")),
      limit: readTerminalEventPageSize(parsed.options.get("--limit")),
      terminalId,
    });
    return writeTerminalResult(result, context, (value) =>
      projectTerminalEventsResult(value, terminalOutputAudience(context.json)),
    );
  });

export const runTerminalRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    requirePositionals(parsed.positionals, 1);
    const terminalId = parsed.positionals[0];
    if (terminalId === undefined) {
      throw new CliArgumentError("The terminal identifier is missing.");
    }
    const result = yield* context.dependencies.readTerminal({
      afterChunkCursor: readCursor(parsed.options.get("--after")),
      limit: readTerminalChunkPageSize(parsed.options.get("--limit")),
      terminalId,
    });
    return writeTerminalResult(result, context, projectTerminalReadResult);
  });
