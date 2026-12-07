import {
  type McpServerChange,
  mcpServersChangeConfirmParametersSchema,
  type McpServersChangePreviewParameters,
  type McpServersChangePreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import type { McpServersCliDependencies } from "./client.js";
import {
  MCP_SERVER_OPTIONS,
  readAddChange,
  readRemoveChange,
  splitServerArguments,
} from "./input.js";
import { formatMcpServersResult, type McpServersResult } from "./output.js";

/** What the MCP server leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<McpServersCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<McpServersResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatMcpServersResult,
    });

/** `maia mcp server list`. */
export const runMcpServerList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { listMcpServers } = context.dependencies;
    if (listMcpServers === undefined)
      return yield* new CliArgumentError("MCP servers are unavailable.");
    requirePositionals(
      parseOptionsWith(tokens, MCP_SERVER_OPTIONS.list).positionals,
      0,
    );
    return write(context)(yield* listMcpServers({}));
  });

/** What a person reads before confirming a change at a terminal. */
const describe = (preview: McpServersChangePreviewResult): string =>
  formatMcpServersResult({ command: preview.method, result: preview });

type ChangeSpec = {
  readonly args?: readonly string[];
  readonly kind: McpServerChange["kind"];
  readonly options: OptionSpec;
  readonly question: string;
  readonly read: (
    parsed: ParsedOptions,
  ) => Effect.Effect<
    McpServersChangePreviewParameters,
    CliArgumentError,
    SecureRandom.SecureRandom
  >;
};

type ConfirmChange = NonNullable<
  CommandContext["dependencies"]["confirmMcpServerChange"]
>;

/** A preview confirms through the leaf of its own action: `remove` cannot confirm an add. */
const confirmOwnKind =
  (kind: McpServerChange["kind"], confirm: ConfirmChange) =>
  (preview: object) =>
    Effect.flatMap(
      confirmParameters(mcpServersChangeConfirmParametersSchema, preview, [
        "current",
      ]),
      (parameters) =>
        parameters.change.kind === kind
          ? confirm(parameters)
          : Effect.fail(
              new CliArgumentError(
                `The piped preview is a ${parameters.change.kind} change; confirm it with 'maia mcp server ${parameters.change.kind} --confirm-stdin'.`,
              ),
            ),
    );

const runChange = (
  tokens: readonly string[],
  context: CommandContext,
  spec: ChangeSpec,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, spec.options);
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
    const { confirmMcpServerChange, previewMcpServerChange } =
      context.dependencies;
    if (
      confirmMcpServerChange === undefined ||
      previewMcpServerChange === undefined
    )
      return yield* new CliArgumentError("MCP server changes are unavailable.");
    return yield* runTwoPhase({
      confirm: confirmOwnKind(spec.kind, confirmMcpServerChange),
      context,
      mode,
      preview: () => Effect.flatMap(spec.read(parsed), previewMcpServerChange),
      prompt: { describe, question: spec.question },
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

/** `maia mcp server add <name> (--command <path> [--arg <a>]... | --url <url>)`. */
export const runMcpServerAdd = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() => {
    const { args, rest } = splitServerArguments(tokens);
    return runChange(rest, context, {
      kind: "add",
      options: MCP_SERVER_OPTIONS.add,
      question: "Register this MCP server on the Node?",
      read: (parsed) => readAddChange(parsed, args),
    });
  });

/** `maia mcp server remove <name> --expected-revision <revision>`. */
export const runMcpServerRemove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "remove",
    options: MCP_SERVER_OPTIONS.remove,
    question:
      "Remove this MCP server? Sessions that selected it launch without it.",
    read: readRemoveChange,
  });
