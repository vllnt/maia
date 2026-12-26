import {
  routineDisableConfirmParametersSchema,
  type RoutineDisablePreviewResult,
  routineMoveConfirmParametersSchema,
  type RoutineMovePreviewResult,
  routineRunConfirmParametersSchema,
  type RoutineRunPreviewResult,
  type RoutineTransitionParameters,
  routineUpdateConfirmParametersSchema,
  type RoutineUpdatePreviewResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { onHolder } from "../../address-space/index.js";
import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  type ParsedOptions,
  parseOptions,
  readPipedPreview,
  readTwoPhaseMode,
  requirePositionals,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/index.js";
import type { CliNodeEffect, ParameterSchema } from "../../local-node/index.js";
import { formatUpdateChanges, type RoutineResult } from "../output/index.js";

import { atRevision, write } from "./core.js";
import {
  readRoutineMoveInput,
  readRoutineTransitionInput,
  readRoutineUpdateInput,
  ROUTINE_MOVE_OPTIONS,
  ROUTINE_TRANSITION_OPTIONS,
  ROUTINE_UPDATE_OPTIONS,
} from "./input.js";

/** The options of a previewed change and how this call confirms; a piped preview names the routine, so no ID. */
const readPreviewed = (
  tokens: readonly string[],
  context: CommandContext,
  options: ReadonlySet<string>,
) => {
  const parsed = parseOptions(tokens, options, new Set(TWO_PHASE_FLAGS));
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
  return { mode, parsed };
};

type Previewed =
  | RoutineDisablePreviewResult
  | RoutineMovePreviewResult
  | RoutineRunPreviewResult
  | RoutineUpdatePreviewResult;

/** The two phases of a previewed change, as the Node a call runs on supplies them. */
type Phases<TPreview extends Previewed, TParameters, TInput> = {
  readonly confirm?: (parameters: TParameters) => CliNodeEffect<RoutineResult>;
  readonly preview?: (input: TInput) => CliNodeEffect<TPreview>;
};

/** What a previewed change reads from its command line, and what its preview shows that its confirmation omits. */
type PreviewedInput<TInput> = {
  readonly options: ReadonlySet<string>;
  readonly previewOnly: readonly string[];
  readonly read: (
    parsed: ParsedOptions,
  ) => Effect.Effect<TInput, CliArgumentError, CliServices>;
};

/** A change the Node previews and a person confirms, and what they read first. */
type PreviewedChange<
  TPreview extends Previewed,
  TParameters extends { readonly routineId: string },
  TInput extends RoutineTransitionParameters,
> = PreviewedInput<TInput> & {
  readonly describe: (preview: TPreview) => string;
  readonly phases: (
    context: CommandContext,
  ) => Phases<TPreview, TParameters, TInput>;
  readonly question: string;
  readonly schema: ParameterSchema<TParameters>;
  readonly verb: string;
};

/** A change that names its routine and revision alone: its preview adds the routine's name. */
const TRANSITION: PreviewedInput<RoutineTransitionParameters> = {
  options: ROUTINE_TRANSITION_OPTIONS,
  previewOnly: ["name"],
  read: readRoutineTransitionInput,
};

/**
 * Confirms a piped preview on the Node that holds the routine it names: the
 * routine ID arrives on standard input, so no route sees it.
 */
const confirmPiped = <
  TPreview extends Previewed,
  TParameters extends { readonly routineId: string },
  TInput extends RoutineTransitionParameters,
>(
  context: CommandContext,
  change: PreviewedChange<TPreview, TParameters, TInput>,
): CommandEffect =>
  Effect.flatMap(
    Effect.flatMap(readPipedPreview(context), (value) =>
      confirmParameters(change.schema, value, change.previewOnly),
    ),
    (confirmation) =>
      onHolder(
        context,
        { id: confirmation.routineId, kind: "routine" },
        (bound) => {
          const { confirm } = change.phases(bound);
          if (confirm === undefined)
            return Effect.fail(
              new CliArgumentError(`Routine ${change.verb} is unavailable.`),
            );
          return Effect.map(confirm(confirmation), (result) =>
            write(result, bound),
          );
        },
      ),
  );

/**
 * The Node previews the routine, then a person confirms, or `--dry-run`
 * previews and `--confirm-stdin` confirms a piped preview on the Node that
 * holds the routine it names.
 */
const runPreviewed = <
  TPreview extends Previewed,
  TParameters extends { readonly routineId: string },
  TInput extends RoutineTransitionParameters,
>(
  tokens: readonly string[],
  context: CommandContext,
  change: PreviewedChange<TPreview, TParameters, TInput>,
): CommandEffect =>
  Effect.gen(function* () {
    const { mode, parsed } = readPreviewed(tokens, context, change.options);
    if (mode === "confirm-stdin") return yield* confirmPiped(context, change);
    const { previewOnly, read, schema, verb } = change;
    const { confirm, preview } = change.phases(context);
    if (confirm === undefined || preview === undefined)
      return yield* new CliArgumentError(`Routine ${verb} is unavailable.`);
    return yield* runTwoPhase({
      confirm: (value) =>
        Effect.flatMap(confirmParameters(schema, value, previewOnly), confirm),
      context,
      mode,
      preview: () =>
        Effect.flatMap(read(parsed), atRevision(preview, context, parsed)),
      prompt: change,
      writeConfirm: (result) => write(result, context),
      writePreview: (result) => write(result, context),
    });
  });

/**
 * `maia routine update <routine-id>`: changes the prompt, the schedule or the
 * Agent of a routine in place. The preview shows each field before and after,
 * and a fire that already started keeps what it started with.
 */
export const runRoutineUpdate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runPreviewed(tokens, context, {
    describe: (preview: RoutineUpdatePreviewResult) =>
      `Update routine ${preview.routineId} "${preview.name}" at revision ${preview.expectedRevision}. A fire that already started keeps what it started with.\n${formatUpdateChanges(preview)}`,
    options: ROUTINE_UPDATE_OPTIONS,
    phases: ({ dependencies }) => ({
      confirm: dependencies.confirmRoutineUpdate,
      preview: dependencies.previewRoutineUpdate,
    }),
    previewOnly: ["changes", "name"],
    question: "Update this routine?",
    read: readRoutineUpdateInput,
    schema: routineUpdateConfirmParametersSchema,
    verb: "update",
  });

/**
 * `maia routine move <routine-id> --project <project-id>`: moves a routine to
 * another Project of the same container. Its state, schedule, webhook triggers
 * and recorded fires stay with it.
 */
export const runRoutineMove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runPreviewed(tokens, context, {
    describe: (preview: RoutineMovePreviewResult) =>
      `Move routine ${preview.routineId} "${preview.name}" at revision ${preview.expectedRevision} from Project ${preview.fromProjectId} to Project ${preview.projectId}. Its webhook triggers (${String(preview.moves.triggers)}) and recorded fires (${String(preview.moves.fires)}) stay attached to it.\n`,
    options: ROUTINE_MOVE_OPTIONS,
    phases: ({ dependencies }) => ({
      confirm: dependencies.confirmRoutineMove,
      preview: dependencies.previewRoutineMove,
    }),
    previewOnly: ["fromProjectId", "moves", "name"],
    question: "Move this routine?",
    read: readRoutineMoveInput,
    schema: routineMoveConfirmParametersSchema,
    verb: "move",
  });

/** `maia routine disable <routine-id>`: final, so a person confirms its preview. */
export const runRoutineDisable = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runPreviewed(tokens, context, {
    ...TRANSITION,
    describe: (preview: RoutineDisablePreviewResult) =>
      `Disable routine ${preview.routineId} "${preview.name}" at revision ${preview.expectedRevision}. It fires no more Sessions and cannot be resumed.\n`,
    phases: ({ dependencies }) => ({
      confirm: dependencies.confirmRoutineDisable,
      preview: dependencies.previewRoutineDisable,
    }),
    question: "Disable this routine for good?",
    schema: routineDisableConfirmParametersSchema,
    verb: "disable",
  });

/**
 * `maia routine run <routine-id>`: a manual fire starts a Session, so a person
 * confirms its preview; the Node's next tick launches it.
 */
export const runRoutineRun = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runPreviewed(tokens, context, {
    ...TRANSITION,
    describe: (preview: RoutineRunPreviewResult) =>
      `Run routine ${preview.routineId} "${preview.name}" at revision ${preview.expectedRevision} now; it starts one Session.\n`,
    phases: ({ dependencies }) => ({
      confirm: dependencies.confirmRoutineRun,
      preview: dependencies.previewRoutineRun,
    }),
    question: "Run this routine now?",
    schema: routineRunConfirmParametersSchema,
    verb: "run",
  });
