import {
  type AgentChange,
  agentsChangeConfirmParametersSchema,
  type AgentsChangePreviewParameters,
  type AgentsChangePreviewResult,
  type AgentsDetectResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  cell,
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  type ParsedOptions,
  parseOptions,
  readTwoPhaseMode,
  requirePositionals,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  writeNodeResult,
  writeSuccess,
} from "../command-line/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import {
  AGENT_OPTIONS,
  readAgentsDetect,
  readAgentsList,
  readAgentsShow,
  readCreateChange,
  readDisableChange,
  readReviseChange,
} from "./input.js";
import { type AgentsResult, formatAgentsResult } from "./output/index.js";

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<AgentsResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatAgentsResult,
    });

/** `maia agents list --project <project-id>`. */
export const runAgentsList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const list = context.dependencies.listAgents;
    if (list === undefined)
      return yield* Effect.die(new Error("Missing Agents client."));
    return write(context)(yield* list(readAgentsList(tokens)));
  });

/** The exit category of a read that ran but could not read one scope. */
const EXIT_PARTIAL = 70;

/** Why a shared-folder refusal happened and the fix, the same one the Node settings page names; the folder loses its control characters, as in the table line. */
const sharedAncestorHint = (folder: string | undefined): string =>
  `Maia's runtime folder or Maia home lies below ${
    folder === undefined
      ? "a shared folder"
      : `the shared folder ${cell(folder)}`
  }, which other users can write, so the Node will not read Skills. Set XDG_RUNTIME_DIR (or runtime.root) and MAIA_HOME to private folders, for example under $HOME, then restart the Node.`;

/** A scope the Node could not read keeps the result and ends `ok: false` with the bounded reason as the code. */
const writeDetect =
  (context: CommandContext) =>
  (result: CliNodeResult<AgentsDetectResult>): number => {
    const scope = result.ok ? result.value.scopes.user : undefined;
    if (!result.ok || scope?.status !== "unavailable")
      return write(context)(result);
    writeSuccess(
      { command: result.value.method, result: result.value },
      {
        ...context,
        error: {
          code: scope.reason,
          message: `The user Skills folders are unavailable: ${scope.reason}.`,
          retryable: scope.reason === "timeout",
        },
        ...(scope.reason === "read_denial_shared_ancestor"
          ? { hint: sharedAncestorHint(scope.folder) }
          : {}),
        ok: false,
      },
      formatAgentsResult,
    );
    return EXIT_PARTIAL;
  };

/** `maia agents detect`: installed harnesses and their user Skills folders. */
export const runAgentsDetect = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const detect = context.dependencies.detectAgents;
    if (detect === undefined)
      return yield* Effect.die(new Error("Missing Agents client."));
    return writeDetect(context)(yield* detect(readAgentsDetect(tokens)));
  });

/** `maia agents show <agent-id>`: the current revision, or `--revision`. */
export const runAgentsShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const show = context.dependencies.showAgent;
    if (show === undefined)
      return yield* Effect.die(new Error("Missing Agents client."));
    return write(context)(yield* show(readAgentsShow(tokens)));
  });

/** What a person reads before confirming an Agent change at a terminal. */
const describe = (preview: AgentsChangePreviewResult): string =>
  formatAgentsResult({ command: preview.method, result: preview });

type ChangeSpec = {
  readonly kind: AgentChange["kind"];
  readonly options: ReadonlySet<string>;
  readonly question: string;
  readonly read: (
    parsed: ParsedOptions,
  ) => Effect.Effect<
    AgentsChangePreviewParameters,
    CliArgumentError,
    SecureRandom.SecureRandom
  >;
};

type ConfirmAgentChange = NonNullable<
  CommandContext["dependencies"]["confirmAgentChange"]
>;

/** A preview confirms through the leaf of its own kind: `create` cannot confirm a disable. */
const confirmOwnKind =
  (kind: AgentChange["kind"], confirm: ConfirmAgentChange) =>
  (preview: object) =>
    Effect.flatMap(
      confirmParameters(agentsChangeConfirmParametersSchema, preview, [
        "agentId",
        "current",
      ]),
      (parameters) =>
        parameters.change.kind === kind
          ? confirm(parameters)
          : Effect.fail(
              new CliArgumentError(
                `The piped preview is a ${parameters.change.kind} change; confirm it with 'maia agents ${parameters.change.kind} --confirm-stdin'.`,
              ),
            ),
    );

/**
 * One Agent change: the Node previews it, then a person confirms, or
 * `--confirm-stdin` confirms a piped preview.
 */
const runChange = (
  tokens: readonly string[],
  context: CommandContext,
  spec: ChangeSpec,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, spec.options, new Set(TWO_PHASE_FLAGS));
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
    const { confirmAgentChange, previewAgentChange } = context.dependencies;
    if (confirmAgentChange === undefined || previewAgentChange === undefined)
      return yield* new CliArgumentError("Agent changes are unavailable.");
    return yield* runTwoPhase({
      confirm: confirmOwnKind(spec.kind, confirmAgentChange),
      context,
      mode,
      preview: () => Effect.flatMap(spec.read(parsed), previewAgentChange),
      prompt: { describe, question: spec.question },
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

/** `maia agents create --project <project-id> …`. */
export const runAgentsCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "create",
    options: AGENT_OPTIONS.create,
    question: "Create this Agent?",
    read: readCreateChange,
  });

/** `maia agents revise <agent-id> --expected-revision <revision> …`. */
export const runAgentsRevise = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "revise",
    options: AGENT_OPTIONS.revise,
    question: "Revise this Agent?",
    read: readReviseChange,
  });

/** `maia agents disable <agent-id> --expected-revision <revision>`. */
export const runAgentsDisable = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "disable",
    options: AGENT_OPTIONS.disable,
    question: "Disable this Agent for good?",
    read: readDisableChange,
  });
