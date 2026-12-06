import {
  projectInstructionsChangeConfirmParametersSchema,
  type ProjectInstructionsChangePreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readPipedPreview,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../local-node/index.js";
import { readTextInput } from "../text-input/index.js";

import type { ProjectInstructionsCliDependencies } from "./client.js";
import {
  readInstructionsSet,
  readInstructionsShow,
  SET_OPTIONS,
} from "./input.js";
import {
  formatProjectInstructionsResult,
  type ProjectInstructionsResult,
} from "./output/index.js";

/** What the Project instructions leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: ProjectInstructionsCliDependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

type Dependencies = CommandContext["dependencies"];

/**
 * A stale revision or a lapsed preview is the Node's `storage_conflict`; the
 * instructions may have changed since, so the person reads them again.
 */
const withStaleHint = (
  result: CliNodeResult<ProjectInstructionsResult>,
  projectId: string,
): CliNodeResult<ProjectInstructionsResult> =>
  !result.ok && result.error.code === "storage_conflict"
    ? {
        ...result,
        error: {
          ...result.error,
          message: `${result.error.message} Run 'maia project instructions show --project ${projectId}' for the current revision, then retry.`,
        },
      }
    : result;

const write =
  (context: CommandContext, projectId: string) =>
  (result: CliNodeResult<ProjectInstructionsResult>): number =>
    writeNodeResult(withStaleHint(result, projectId), context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatProjectInstructionsResult,
    });

const unavailable = () =>
  Effect.die(new Error("Missing Project instructions client."));

/** `maia project instructions show --project <project-id>`. */
export const runProjectInstructionsShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const show = context.dependencies.showProjectInstructions;
    if (show === undefined) return yield* unavailable();
    const input = readInstructionsShow(tokens);
    return write(context, input.projectId)(yield* show(input));
  });

/**
 * The revision a change replaces: the one the person named, or else the
 * instructions' current one, 0 for a Project that never had any. The Node
 * still compares it when it applies the change, so instructions changed after
 * the read stay untouched and the call fails.
 */
const revisionToReplace = (
  show: NonNullable<Dependencies["showProjectInstructions"]>,
  projectId: string,
  named: string | undefined,
): CliNodeEffect<string> =>
  named === undefined
    ? Effect.map(show({ projectId }), (shown): CliNodeResult<string> =>
        shown.ok
          ? { ok: true, value: shown.value.instructions?.revision ?? "0" }
          : shown,
      )
    : Effect.succeed({ ok: true, value: named });

/** The Node's preview of the new text: read from `--file` or standard input, never prompted for. */
const previewChange = (
  context: CommandContext,
  input: ReturnType<typeof readInstructionsSet>,
  node: {
    readonly preview: NonNullable<
      Dependencies["previewProjectInstructionsChange"]
    >;
    readonly show: NonNullable<Dependencies["showProjectInstructions"]>;
  },
): Effect.Effect<
  CliNodeResult<ProjectInstructionsChangePreviewResult>,
  CliArgumentError,
  SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const text = yield* readTextInput(input.file, context.io, "instructions");
    const expected = yield* revisionToReplace(
      node.show,
      input.projectId,
      input.revision,
    );
    if (!expected.ok) return expected;
    const commandId = yield* commandIdentifier(input.commandId);
    return yield* node.preview({
      commandId,
      expectedRevision: expected.value,
      projectId: input.projectId,
      text,
    });
  });

/** The confirmation fields of a preview: the preview proves what it binds, and the actor and method are its own. */
const confirmInstructionsParameters = (preview: object) =>
  confirmParameters(projectInstructionsChangeConfirmParametersSchema, preview);

/** What a person reads before confirming new instructions at a terminal. */
const PROMPT = {
  describe: (preview: ProjectInstructionsChangePreviewResult): string =>
    formatProjectInstructionsResult({
      command: preview.method,
      result: preview,
    }),
  question: "Set these instructions?",
};

/**
 * Confirms a piped preview on the Node the command addresses. The Project ID
 * arrives on standard input, so no route sees it: with more than one Node, the
 * confirmation goes where `--node` points, as the preview does.
 */
const confirmPiped = (context: CommandContext): CommandEffect =>
  Effect.flatMap(
    Effect.flatMap(readPipedPreview(context), confirmInstructionsParameters),
    (confirmation) => {
      const confirm = context.dependencies.confirmProjectInstructionsChange;
      if (confirm === undefined) return unavailable();
      return Effect.map(
        confirm(confirmation),
        write(context, confirmation.projectId),
      );
    },
  );

/** `--confirm-stdin` takes the text, revision and command from the piped preview, so it takes no other option. */
const confirmFromStdin = (
  parsed: ParsedOptions,
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parsed.positionals, 0);
    if (parsed.options.size > 0)
      return yield* new CliArgumentError(
        "'--confirm-stdin' takes the text, revision and command from the piped preview, and no other option.",
      );
    return yield* confirmPiped(context);
  });

/**
 * `maia project instructions set --project <project-id>`: the Node previews
 * the new text, then a person confirms, or `--confirm-stdin` confirms a piped
 * preview.
 */
export const runProjectInstructionsSet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, SET_OPTIONS, new Set(TWO_PHASE_FLAGS));
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin")
      return yield* confirmFromStdin(parsed, context);
    const {
      confirmProjectInstructionsChange: confirm,
      previewProjectInstructionsChange: preview,
      showProjectInstructions: show,
    } = context.dependencies;
    if (confirm === undefined || preview === undefined || show === undefined)
      return yield* unavailable();
    const input = readInstructionsSet(parsed);
    const writeResult = write(context, input.projectId);
    return yield* runTwoPhase({
      confirm: (previewed) =>
        Effect.flatMap(confirmInstructionsParameters(previewed), confirm),
      context,
      mode,
      preview: () => previewChange(context, input, { preview, show }),
      prompt: PROMPT,
      writeConfirm: writeResult,
      writePreview: writeResult,
    });
  });
