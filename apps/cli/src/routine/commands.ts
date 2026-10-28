import {
  routineCreateConfirmParametersSchema,
  routineCreatePreviewParametersSchema,
  routineDisableConfirmParametersSchema,
  type RoutineDisablePreviewResult,
  routineRunConfirmParametersSchema,
  type RoutineRunPreviewResult,
  type RoutineTransitionParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  parseOptions,
  readTwoPhaseMode,
  requirePositionals,
  runInputTwoPhase,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  writeNodeResult,
} from "../command-line/index.js";
import type {
  CliNodeEffect,
  CliNodeResult,
  ParameterSchema,
} from "../local-node/index.js";

import {
  readRoutineList,
  readRoutineShow,
  readRoutineTransition,
  readRoutineTransitionInput,
  ROUTINE_TRANSITION_OPTIONS,
} from "./input.js";
import { formatRoutineResult, type RoutineResult } from "./output/index.js";

const write = (
  result: CliNodeResult<RoutineResult>,
  context: CommandContext,
): number =>
  writeNodeResult(result, context, {
    toResult: (value) => ({ command: value.method, result: value }),
    toText: formatRoutineResult,
  });

const run = <TInput>(
  operation: ((input: TInput) => CliNodeEffect<RoutineResult>) | undefined,
  input: Effect.Effect<TInput, never, CliServices>,
  context: CommandContext,
): CommandEffect => {
  if (operation === undefined)
    return Effect.die(new Error("Missing routine client."));
  return input.pipe(
    Effect.flatMap(operation),
    Effect.map((result) => write(result, context)),
  );
};

/** `maia routine list`. */
export const runRoutineList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    run(
      context.dependencies.listRoutines,
      Effect.succeed(readRoutineList(tokens)),
      context,
    ),
  );

/** `maia routine show <routine-id>`. */
export const runRoutineShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    run(
      context.dependencies.showRoutine,
      Effect.succeed(readRoutineShow(tokens)),
      context,
    ),
  );

/** `maia routine pause <routine-id>`. */
export const runRoutinePause = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    run(
      context.dependencies.pauseRoutine,
      readRoutineTransition(tokens),
      context,
    ),
  );

/** `maia routine resume <routine-id>`. */
export const runRoutineResume = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    run(
      context.dependencies.resumeRoutine,
      readRoutineTransition(tokens),
      context,
    ),
  );

/** The options of a previewed change and how this call confirms; a piped preview names the routine, so no ID. */
const readPreviewed = (tokens: readonly string[], context: CommandContext) => {
  const parsed = parseOptions(
    tokens,
    ROUTINE_TRANSITION_OPTIONS,
    new Set(TWO_PHASE_FLAGS),
  );
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
  return { mode, parsed };
};

type Previewed = RoutineDisablePreviewResult | RoutineRunPreviewResult;

/** A change the Node previews and a person confirms, and what they read first. */
type PreviewedChange<TPreview extends Previewed, TParameters> = {
  readonly confirm?: (parameters: TParameters) => CliNodeEffect<RoutineResult>;
  readonly describe: (preview: TPreview) => string;
  readonly preview?: (
    input: RoutineTransitionParameters,
  ) => CliNodeEffect<TPreview>;
  readonly question: string;
  readonly schema: ParameterSchema<TParameters>;
  readonly verb: string;
};

/**
 * The Node previews the routine, then a person confirms, or `--dry-run`
 * previews and `--confirm-stdin` confirms a piped preview.
 */
const runPreviewed = <TPreview extends Previewed, TParameters>(
  tokens: readonly string[],
  context: CommandContext,
  change: PreviewedChange<TPreview, TParameters>,
): CommandEffect =>
  Effect.gen(function* () {
    const { mode, parsed } = readPreviewed(tokens, context);
    const { confirm, preview, schema, verb } = change;
    if (confirm === undefined || preview === undefined)
      return yield* new CliArgumentError(`Routine ${verb} is unavailable.`);
    return yield* runTwoPhase({
      confirm: (value) =>
        Effect.flatMap(confirmParameters(schema, value, ["name"]), confirm),
      context,
      mode,
      preview: () =>
        Effect.flatMap(readRoutineTransitionInput(parsed), preview),
      prompt: change,
      writeConfirm: (result) => write(result, context),
      writePreview: (result) => write(result, context),
    });
  });

/** `maia routine disable <routine-id>`: final, so a person confirms its preview. */
export const runRoutineDisable = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runPreviewed(tokens, context, {
    confirm: context.dependencies.confirmRoutineDisable,
    describe: (preview: RoutineDisablePreviewResult) =>
      `Disable routine ${preview.routineId} "${preview.name}" at revision ${preview.expectedRevision}. It fires no more Sessions and cannot be resumed.\n`,
    preview: context.dependencies.previewRoutineDisable,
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
    confirm: context.dependencies.confirmRoutineRun,
    describe: (preview: RoutineRunPreviewResult) =>
      `Run routine ${preview.routineId} "${preview.name}" at revision ${preview.expectedRevision} now; it starts one Session.\n`,
    preview: context.dependencies.previewRoutineRun,
    question: "Run this routine now?",
    schema: routineRunConfirmParametersSchema,
    verb: "run",
  });

/** `maia routine create`: the schedule arrives on standard input and a preview binds it. */
export const runRoutineCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmRoutineCreate,
    confirmSchema: routineCreateConfirmParametersSchema,
    context,
    label: "routine input",
    preview: context.dependencies.previewRoutineCreate,
    previewOnly: ["nextFires", "routineId"],
    previewSchema: routineCreatePreviewParametersSchema,
    tokens,
    write: (result) => write(result, context),
  });
