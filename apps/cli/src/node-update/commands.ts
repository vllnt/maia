import {
  nodeUpdateRollbackConfirmParametersSchema,
  type NodeUpdateRollbackPreviewParameters,
  type NodeUpdateRollbackPreviewResult,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  type CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptions,
  parseOptionsWith,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";
import { commandIdentifier } from "../local-node/index.js";

import type { NodeUpdateCliDependencies } from "./client.js";
import {
  type CliNodeUpdateResult,
  formatNodeUpdateResult,
  type NodeUpdateResult,
} from "./output.js";

/** What the update leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: NodeUpdateCliDependencies;
};

type CommandEffect = Effect.Effect<number, CliArgumentError, Crypto.Crypto>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<NodeUpdateResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value): CliNodeUpdateResult => ({
        command: value.method,
        result: value,
      }),
      toText: formatNodeUpdateResult,
    });

const missingClient = () =>
  Effect.die(new Error("Missing node update client."));

/** `maia node update show`. */
export const runNodeUpdateShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    const { showNodeUpdate } = context.dependencies;
    if (showNodeUpdate === undefined) return yield* missingClient();
    return write(context)(yield* showNodeUpdate());
  });

const PAUSE_OPTIONS = new Set(["--command-id", "--reason"]);

/** `maia node update pause [--reason <text>]`. */
export const runNodeUpdatePause = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { options, positionals } = parseOptions(tokens, PAUSE_OPTIONS);
    requirePositionals(positionals, 0);
    const { pauseNodeUpdate } = context.dependencies;
    if (pauseNodeUpdate === undefined) return yield* missingClient();
    const commandId = yield* commandIdentifier(options.get("--command-id"));
    const reason = options.get("--reason");
    return write(context)(
      yield* pauseNodeUpdate({
        commandId,
        ...(reason === undefined ? {} : { reason }),
      }),
    );
  });

/** `maia node update resume`. */
export const runNodeUpdateResume = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { options, positionals } = parseOptions(
      tokens,
      new Set(["--command-id"]),
    );
    requirePositionals(positionals, 0);
    const { resumeNodeUpdate } = context.dependencies;
    if (resumeNodeUpdate === undefined) return yield* missingClient();
    const commandId = yield* commandIdentifier(options.get("--command-id"));
    return write(context)(yield* resumeNodeUpdate({ commandId }));
  });

const ROLLBACK_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const ROLLBACK_PROMPT = {
  describe: (preview: NodeUpdateRollbackPreviewResult): string =>
    formatNodeUpdateResult({ command: preview.method, result: preview }),
  question: "Roll this Node back to its last good release?",
};

type RollbackClient = Pick<
  NodeUpdateCliDependencies,
  "confirmNodeUpdateRollback" | "previewNodeUpdateRollback"
>;

/** The rollback's two calls: the preview of the Node and ID named, and the confirmation of a preview. */
const rollbackCalls = (client: RollbackClient, parsed: ParsedOptions) => ({
  confirm: (preview: object) =>
    Effect.flatMap(
      confirmParameters(nodeUpdateRollbackConfirmParametersSchema, preview),
      client.confirmNodeUpdateRollback,
    ),
  preview: () =>
    Effect.flatMap(
      Effect.map(
        commandIdentifier(parsed.options.get("--command-id")),
        (commandId): NodeUpdateRollbackPreviewParameters => ({
          commandId,
          node: parsed.positionals[0] ?? "",
        }),
      ),
      client.previewNodeUpdateRollback,
    ),
});

/** `maia node update rollback <node>`: preview, confirm, and the next update run takes the Node back. */
export const runNodeUpdateRollback = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, ROLLBACK_OPTIONS);
    const mode = readTwoPhaseMode(parsed.flags, context);
    requirePositionals(parsed.positionals, mode === "confirm-stdin" ? 0 : 1);
    const { confirmNodeUpdateRollback, previewNodeUpdateRollback } =
      context.dependencies;
    if (
      confirmNodeUpdateRollback === undefined ||
      previewNodeUpdateRollback === undefined
    )
      return yield* missingClient();
    const client = { confirmNodeUpdateRollback, previewNodeUpdateRollback };
    return yield* runTwoPhase({
      ...rollbackCalls(client, parsed),
      context,
      mode,
      prompt: ROLLBACK_PROMPT,
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });
