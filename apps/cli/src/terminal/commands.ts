import type { TerminalCreateResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  type ParsedOptions,
  parseOptions,
  readCursor,
  readPageSize,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

import { readTerminalColumns, readTerminalRows } from "./arguments.js";
import type { CreateTerminalInput } from "./client.js";
import {
  runTerminalClose,
  runTerminalControllerCommand,
  runTerminalInputCommand,
  runTerminalResize,
  runTerminalSignal,
} from "./control-commands.js";
import {
  projectTerminalEventsResult,
  projectTerminalListResult,
  projectTerminalReadResult,
  projectTerminalShowResult,
  terminalOutputAudience,
} from "./output/index.js";

type UnavailableTerminalCreateResult = Extract<
  TerminalCreateResult,
  { readonly accepted: false }
>;

const summarizeTerminalCreation = (result: TerminalCreateResult) => {
  if (!("accepted" in result) || result.accepted) return result;
  const unavailableResult: UnavailableTerminalCreateResult = result;
  return {
    accepted: unavailableResult.accepted,
    delivery: unavailableResult.delivery,
    receipt: unavailableResult.receipt,
    state: unavailableResult.terminal.state,
    terminalId: unavailableResult.terminal.id,
    unavailability: unavailableResult.terminal.unavailability,
    workspaceId: unavailableResult.terminal.workspaceId,
    workspaceRevision: unavailableResult.terminal.workspaceRevision,
  };
};

const readTerminalEventPageSize = (value: string | undefined): number => {
  if (value === undefined) return 2;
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

const parseTerminalCreate = (
  tokens: readonly string[],
): { readonly parsed: ParsedOptions; readonly workspaceId: string } => {
  const parsed = parseOptions(
    tokens,
    new Set(["--columns", "--command-id", "--rows"]),
    new Set(["--interactive"]),
  );
  requirePositionals(
    parsed.positionals,
    1,
    "maia terminal create <workspace-id> [--interactive --columns <columns> --rows <rows>]",
  );
  const workspaceId = parsed.positionals[0];
  if (workspaceId === undefined) {
    throw new CliArgumentError("The workspace identifier is missing.");
  }
  return { parsed, workspaceId };
};

const makeTerminalCreateInput = (
  parsed: ParsedOptions,
  workspaceId: string,
): CreateTerminalInput => {
  const interactive = parsed.flags.has("--interactive");
  if (
    !interactive &&
    (parsed.options.has("--columns") || parsed.options.has("--rows"))
  ) {
    throw new CliArgumentError(
      "Options '--columns' and '--rows' require '--interactive'.",
    );
  }
  const commandId = parsed.options.get("--command-id");
  return interactive
    ? {
        columns: readTerminalColumns(parsed.options.get("--columns"), 80),
        ...(commandId === undefined ? {} : { commandId }),
        interactive: true,
        rows: readTerminalRows(parsed.options.get("--rows"), 24),
        workspaceId,
      }
    : {
        ...(commandId === undefined ? {} : { commandId }),
        workspaceId,
      };
};

const runTerminalCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { parsed, workspaceId } = parseTerminalCreate(tokens);
    const input = makeTerminalCreateInput(parsed, workspaceId);
    const result = yield* context.dependencies.createTerminal(input);
    return writeNodeResult(result, context, (value) => ({
      command: "terminal.create",
      result: summarizeTerminalCreation(value),
    }));
  });

const parseTerminalList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--workspace"]),
  );
  requirePositionals(
    parsed.positionals,
    0,
    "maia terminal list --workspace <id>",
  );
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

const runTerminalList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const page = parseTerminalList(tokens);
    const { workspaceId } = page;
    const result = yield* context.dependencies.listTerminals(page);
    return writeNodeResult(result, context, (value) =>
      projectTerminalListResult(
        value,
        workspaceId,
        terminalOutputAudience(context.json),
      ),
    );
  });

const runTerminalShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia terminal show <terminal-id>",
    );
    const terminalId = parsed.positionals[0];
    if (terminalId === undefined) {
      throw new CliArgumentError("The terminal identifier is missing.");
    }
    const result = yield* context.dependencies.showTerminal(terminalId);
    return writeNodeResult(result, context, (value) =>
      projectTerminalShowResult(value, terminalOutputAudience(context.json)),
    );
  });

const runTerminalEvents = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    requirePositionals(
      parsed.positionals,
      1,
      "maia terminal events <terminal-id>",
    );
    const terminalId = parsed.positionals[0];
    if (terminalId === undefined) {
      throw new CliArgumentError("The terminal identifier is missing.");
    }
    const result = yield* context.dependencies.listTerminalEvents({
      afterTerminalCursor: readCursor(parsed.options.get("--after")),
      limit: readTerminalEventPageSize(parsed.options.get("--limit")),
      terminalId,
    });
    return writeNodeResult(result, context, (value) =>
      projectTerminalEventsResult(value, terminalOutputAudience(context.json)),
    );
  });

const runTerminalRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    requirePositionals(
      parsed.positionals,
      1,
      "maia terminal read <terminal-id>",
    );
    const terminalId = parsed.positionals[0];
    if (terminalId === undefined) {
      throw new CliArgumentError("The terminal identifier is missing.");
    }
    const result = yield* context.dependencies.readTerminal({
      afterChunkCursor: readCursor(parsed.options.get("--after")),
      limit: readTerminalChunkPageSize(parsed.options.get("--limit")),
      terminalId,
    });
    return writeNodeResult(result, context, projectTerminalReadResult);
  });

export const runTerminalCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "close") return runTerminalClose(rest, context);
  if (subcommand === "controller")
    return runTerminalControllerCommand(rest, context);
  if (subcommand === "create") return runTerminalCreate(rest, context);
  if (subcommand === "events") return runTerminalEvents(rest, context);
  if (subcommand === "input") return runTerminalInputCommand(rest, context);
  if (subcommand === "list") return runTerminalList(rest, context);
  if (subcommand === "read") return runTerminalRead(rest, context);
  if (subcommand === "resize") return runTerminalResize(rest, context);
  if (subcommand === "show") return runTerminalShow(rest, context);
  if (subcommand === "signal") return runTerminalSignal(rest, context);
  throw new CliArgumentError(
    "Usage: maia terminal <create|list|show|events|read|controller|input|resize|signal|close>",
  );
};
