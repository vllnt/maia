import {
  connectionGrantSetConfirmParametersSchema,
  connectionPoolSetConfirmParametersSchema,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliDependencies,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  type ParsedOptions,
  parseOptions,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  writeNodeResult,
} from "../../command-line/index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import type { Operation } from "../client/index.js";

import {
  type CliConnectionAccessResult,
  type ConnectionAccessResult,
  formatConnectionAccessResult,
} from "./format.js";
import {
  GRANT_SET_OPTIONS,
  POOL_SET_OPTIONS,
  readGrantList,
  readGrantPreview,
  readPoolList,
  readPoolPreview,
} from "./input.js";

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ConnectionAccessResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value): CliConnectionAccessResult => ({
        command: value.method,
        result: value,
      }),
      toText: formatConnectionAccessResult,
    });

const unavailable = () =>
  new CliArgumentError("Connection grants and pools are unavailable.");

type Step<TInput, TResult> = (
  dependencies: CliDependencies,
) => Operation<TInput, TResult> | undefined;

const list =
  <TParameters>(
    step: Step<TParameters, ConnectionAccessResult>,
    read: (tokens: readonly string[]) => TParameters,
  ) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.gen(function* () {
      const operation = step(context.dependencies);
      if (operation === undefined) return yield* unavailable();
      return write(context)(yield* operation(read(tokens)));
    });

/** `maia connection grant list`: which accounts each Workspace or Project may use. */
export const runConnectionGrantList = list(
  (dependencies) => dependencies.listConnectionGrants,
  readGrantList,
);

/** `maia connection pool list`: the pool of each Workspace or Project. */
export const runConnectionPoolList = list(
  (dependencies) => dependencies.listConnectionPools,
  readPoolList,
);

const PROMPT = {
  describe: (preview: ConnectionAccessResult) =>
    formatConnectionAccessResult({ command: preview.method, result: preview }),
  question: "Apply this change?",
};

type SetSpec<TPreviewInput, TConfirmInput> = {
  readonly confirm: Step<TConfirmInput, ConnectionAccessResult>;
  readonly confirmSchema: Parameters<
    typeof confirmParameters<TConfirmInput>
  >[0];
  readonly flags: readonly string[];
  readonly options: ReadonlySet<string>;
  readonly preview: Step<TPreviewInput, ConnectionAccessResult>;
  /** The preview's fields its confirmation refuses. */
  readonly previewOnly: readonly string[];
  readonly read: (
    parsed: ParsedOptions,
  ) => Effect.Effect<TPreviewInput, never, SecureRandom.SecureRandom>;
};

/** The Node previews a change, then a person confirms, or `--confirm-stdin` confirms a piped preview. */
const runSet = <TPreviewInput, TConfirmInput>(
  spec: SetSpec<TPreviewInput, TConfirmInput>,
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, spec.options, new Set(spec.flags));
    const mode = readTwoPhaseMode(parsed.flags, context);
    const send = spec.confirm(context.dependencies);
    const preview = spec.preview(context.dependencies);
    if (send === undefined || preview === undefined)
      return yield* unavailable();
    return yield* runTwoPhase({
      confirm: (previewed) =>
        Effect.flatMap(
          confirmParameters(spec.confirmSchema, previewed, spec.previewOnly),
          send,
        ),
      context,
      mode,
      preview: () => Effect.flatMap(spec.read(parsed), preview),
      prompt: PROMPT,
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

const set =
  <TPreviewInput, TConfirmInput>(spec: SetSpec<TPreviewInput, TConfirmInput>) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    runSet(spec, tokens, context);

/** `maia connection grant set <connection> (--project | --container) [--revoke]`. */
export const runConnectionGrantSet = set({
  confirm: (dependencies) => dependencies.confirmConnectionGrant,
  confirmSchema: connectionGrantSetConfirmParametersSchema,
  flags: ["--revoke", ...TWO_PHASE_FLAGS],
  options: GRANT_SET_OPTIONS,
  preview: (dependencies) => dependencies.previewConnectionGrant,
  previewOnly: ["current"],
  read: readGrantPreview,
});

/**
 * `maia connection pool set (--project | --container) --mode <mode> [<connection>...]`:
 * the pool names exact accounts, each already granted to that scope.
 */
export const runConnectionPoolSet = set({
  confirm: (dependencies) => dependencies.confirmConnectionPool,
  confirmSchema: connectionPoolSetConfirmParametersSchema,
  flags: TWO_PHASE_FLAGS,
  options: POOL_SET_OPTIONS,
  preview: (dependencies) => dependencies.previewConnectionPool,
  previewOnly: ["current"],
  read: readPoolPreview,
});
