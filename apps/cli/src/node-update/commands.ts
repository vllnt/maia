import {
  nodeUpdateApplyConfirmParametersSchema,
  type NodeUpdateApplyPreviewResult,
  nodeUpdateRollbackConfirmParametersSchema,
  type NodeUpdateRollbackPreviewResult,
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
  parseOptions,
  parseOptionsWith,
  readOptionalRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";
import { changeAtRevision, commandIdentifier } from "../local-node/index.js";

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

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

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

/** `maia node update check`. */
export const runNodeUpdateCheck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    const { checkNodeUpdate } = context.dependencies;
    if (checkNodeUpdate === undefined) return yield* missingClient();
    return write(context)(yield* checkNodeUpdate());
  });

/** `maia node update status`. */
export const runNodeUpdateStatus = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    const { showNodeUpdateStatus } = context.dependencies;
    if (showNodeUpdateStatus === undefined) return yield* missingClient();
    return write(context)(yield* showNodeUpdateStatus());
  });

/** `maia node update policy show`. */
export const runNodeUpdatePolicyShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    const { getNodeUpdatePolicy } = context.dependencies;
    if (getNodeUpdatePolicy === undefined) return yield* missingClient();
    return write(context)(yield* getNodeUpdatePolicy());
  });

const POLICY_SET_OPTIONS = new Set(["--command-id", "--expected-revision"]);
const POLICIES = ["automatic", "notify", "manual"] as const;

/** The policy word the person typed, narrowed to the protocol's three values. */
const readPolicyWord = (word: string | undefined) => {
  const policy = POLICIES.find((candidate) => candidate === word);
  if (policy === undefined)
    throw new CliArgumentError(
      "The update policy must be 'automatic', 'notify' or 'manual'.",
    );
  return policy;
};

/**
 * `maia node update policy set <automatic|notify|manual>`: a change to the
 * policy at the revision the person named, or else at the one a read of the
 * policy shows now.
 */
export const runNodeUpdatePolicySet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { options, positionals } = parseOptions(tokens, POLICY_SET_OPTIONS);
    requirePositionals(positionals, 1);
    const { getNodeUpdatePolicy, setNodeUpdatePolicy } = context.dependencies;
    if (getNodeUpdatePolicy === undefined || setNodeUpdatePolicy === undefined)
      return yield* missingClient();
    const value = readPolicyWord(positionals[0]);
    const named = readOptionalRevision(options);
    const commandId = yield* commandIdentifier(options.get("--command-id"));
    const changed = yield* changeAtRevision(named, {
      change: (revision) => setNodeUpdatePolicy({ commandId, revision, value }),
      read: getNodeUpdatePolicy,
      retry: `node update policy set ${value}`,
      revisionOf: ({ revision }) => ({ ok: true, value: revision }),
    });
    return write(context)(changed);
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

const TWO_PHASE_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

/** The command ID and the Node a person named: what a rollback preview and an update preview both take. */
const previewInput = (parsed: ParsedOptions) =>
  Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ commandId, node: parsed.positionals[0] ?? "" }),
  );

const ROLLBACK_PROMPT = {
  describe: (preview: NodeUpdateRollbackPreviewResult): string =>
    formatNodeUpdateResult({ command: preview.method, result: preview }),
  question: "Roll this Node back to its last good release?",
};

const APPLY_PROMPT = {
  describe: (preview: NodeUpdateApplyPreviewResult): string =>
    formatNodeUpdateResult({ command: preview.method, result: preview }),
  question: "Ask the updater to install this release on this Node?",
};

type RollbackClient = Pick<
  NodeUpdateCliDependencies,
  "confirmNodeUpdateRollback" | "previewNodeUpdateRollback"
>;

type ApplyClient = Pick<
  NodeUpdateCliDependencies,
  "confirmNodeUpdateApply" | "previewNodeUpdateApply"
>;

/** The rollback's two calls: the preview of the Node and ID named, and the confirmation of a preview. */
const rollbackCalls = (client: RollbackClient, parsed: ParsedOptions) => ({
  confirm: (preview: object) =>
    Effect.flatMap(
      confirmParameters(nodeUpdateRollbackConfirmParametersSchema, preview),
      client.confirmNodeUpdateRollback,
    ),
  preview: () =>
    Effect.flatMap(previewInput(parsed), client.previewNodeUpdateRollback),
});

/** The update's two calls, shaped like the rollback's. */
const applyCalls = (client: ApplyClient, parsed: ParsedOptions) => ({
  confirm: (preview: object) =>
    Effect.flatMap(
      confirmParameters(nodeUpdateApplyConfirmParametersSchema, preview),
      client.confirmNodeUpdateApply,
    ),
  preview: () =>
    Effect.flatMap(previewInput(parsed), client.previewNodeUpdateApply),
});

/** `maia node update rollback <node>`: preview, confirm, and the next update run takes the Node back. */
export const runNodeUpdateRollback = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, TWO_PHASE_OPTIONS);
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

/** `maia node update apply <node>`: preview, confirm, and the next update run installs the release it found. */
export const runNodeUpdateApply = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, TWO_PHASE_OPTIONS);
    const mode = readTwoPhaseMode(parsed.flags, context);
    requirePositionals(parsed.positionals, mode === "confirm-stdin" ? 0 : 1);
    const { confirmNodeUpdateApply, previewNodeUpdateApply } =
      context.dependencies;
    if (
      confirmNodeUpdateApply === undefined ||
      previewNodeUpdateApply === undefined
    )
      return yield* missingClient();
    const client = { confirmNodeUpdateApply, previewNodeUpdateApply };
    return yield* runTwoPhase({
      ...applyCalls(client, parsed),
      context,
      mode,
      prompt: APPLY_PROMPT,
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });
