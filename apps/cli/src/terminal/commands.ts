import * as Sdk from "@maiaos/sdk";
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

import {
  readBoundedInteger,
  readTerminalColumns,
  readTerminalRows,
} from "./arguments.js";
import type { CreateTerminalInput } from "./client.js";
import * as Output from "./output/index.js";
import { lookupShellIntegration } from "./shell-integration/index.js";

type UnavailableTerminalCreateResult = Extract<
  Sdk.TerminalCreateResult,
  { readonly accepted: false }
>;

/** The Node recorded the Terminal as unavailable: the create failed, by its typed code. */
const unavailableCreateError = ({
  receipt,
  terminal,
}: UnavailableTerminalCreateResult): Sdk.ProtocolError => ({
  code: terminal.unavailability.code,
  message: `${terminal.id} is unavailable on this ${terminal.unavailability.platform} Node (${terminal.unavailability.code}); receipt ${receipt.receiptId} records it.`,
  retryable: false,
});

const readTerminalLimit = (
  value: string | undefined,
  fallback: number,
  maximum: number,
): number =>
  readBoundedInteger(value ?? String(fallback), {
    maximum,
    minimum: 1,
    name: "--limit",
  });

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
    return Output.writeTerminalResult(result, context, (value) => ({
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
    return Output.writeTerminalResult(result, context, (value) =>
      Output.projectTerminalListResult(
        value,
        workspaceId,
        Output.terminalOutputAudience(context.json),
      ),
    );
  });

const requireTerminalId = (positionals: readonly string[]): string => {
  requirePositionals(positionals, 1);
  const terminalId = positionals[0];
  if (terminalId === undefined)
    throw new CliArgumentError("The terminal identifier is missing.");
  return terminalId;
};

export const runTerminalShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const terminalId = requireTerminalId(
      parseOptions(tokens, new Set()).positionals,
    );
    const result = yield* context.dependencies.showTerminal(terminalId);
    return Output.writeTerminalResult(result, context, (value) =>
      Output.projectTerminalShowResult(
        value,
        Output.terminalOutputAudience(context.json),
      ),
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
      limit: readTerminalLimit(parsed.options.get("--limit"), 20, 32),
      terminalId,
    });
    return Output.writeTerminalResult(result, context, (value) =>
      Output.projectTerminalEventsResult(
        value,
        Output.terminalOutputAudience(context.json),
      ),
    );
  });

export const runTerminalRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    const terminalId = requireTerminalId(parsed.positionals);
    const result = yield* context.dependencies.readTerminal({
      afterChunkCursor: readCursor(parsed.options.get("--after")),
      limit: readTerminalLimit(parsed.options.get("--limit"), 2, 8),
      terminalId,
    });
    return Output.writeTerminalResult(
      result,
      context,
      Output.projectTerminalReadResult,
    );
  });

export const runTerminalScreen = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const terminalId = requireTerminalId(
      parseOptions(tokens, new Set()).positionals,
    );
    const { readTerminalScreen } = context.dependencies;
    if (readTerminalScreen === undefined)
      return reportError(
        {
          code: "command_not_implemented",
          message: "Terminal screen is unavailable.",
          retryable: false,
        },
        context,
      );
    return Output.writeTerminalResult(
      yield* readTerminalScreen({ terminalId }),
      context,
      (result) => ({ command: "terminal.screen", result }),
    );
  });

const WAIT_OPTIONS = new Set([
  "--after",
  "--pattern",
  "--quiet-ms",
  "--timeout-ms",
  "--until",
]);
const WAIT_FLAGS = new Set(["--regex"]);

const readWaitMs = (parsed: ParsedOptions, name: string, minimum: number) => {
  const raw = parsed.options.get(name);
  return raw === undefined
    ? undefined
    : readBoundedInteger(raw, {
        maximum: Sdk.MAX_TERMINAL_OBSERVER_WAIT_MS,
        minimum,
        name,
      });
};

const parseTerminalWait = (
  tokens: readonly string[],
): Sdk.TerminalWaitParameters => {
  const parsed = parseOptions(tokens, WAIT_OPTIONS, WAIT_FLAGS);
  const terminalId = requireTerminalId(parsed.positionals);
  const pattern = parsed.options.get("--pattern");
  const quietMs = readWaitMs(
    parsed,
    "--quiet-ms",
    Sdk.MIN_TERMINAL_WAIT_QUIET_MS,
  );
  const timeoutMs = readWaitMs(parsed, "--timeout-ms", 1);
  const after = parsed.options.get("--after");
  const quietDefault = quietMs === undefined ? "exit" : "quiet";
  const until =
    parsed.options.get("--until") ??
    (pattern === undefined ? quietDefault : "pattern");
  const checked = Sdk.terminalWaitParametersSchema.safeParse({
    ...(after === undefined ? {} : { afterCursor: readCursor(after) }),
    ...(pattern === undefined ? {} : { pattern }),
    ...(parsed.flags.has("--regex") ? { patternMode: "regex" as const } : {}),
    ...(quietMs === undefined ? {} : { quietMs }),
    terminalId,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    until,
  });
  if (!checked.success)
    throw new CliArgumentError("Invalid terminal wait options.");
  return checked.data;
};

export const runTerminalWait = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseTerminalWait(tokens);
    const { waitTerminal } = context.dependencies;
    if (waitTerminal === undefined)
      return reportError(
        {
          code: "command_not_implemented",
          message: "Terminal wait is unavailable.",
          retryable: false,
        },
        context,
      );
    return Output.writeTerminalResult(
      yield* waitTerminal(input),
      context,
      (result) => ({ command: "terminal.wait", result }),
    );
  });

export const runTerminalShellIntegration = (
  [shell, ...rest]: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.sync(() => {
    const script =
      rest.length === 0 ? lookupShellIntegration(shell) : undefined;
    if (script === undefined)
      throw new CliArgumentError("Name one shell: bash, zsh or fish.");
    context.io.stdout(script);
    return 0;
  });
