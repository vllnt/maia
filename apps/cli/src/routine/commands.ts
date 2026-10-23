import {
  routineCreateConfirmParametersSchema,
  routineCreatePreviewParametersSchema,
  routineDisableConfirmParametersSchema,
  type RoutineDisablePreviewResult,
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
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";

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

/** What a person reads before disabling a routine for good at a terminal. */
const DISABLE_PROMPT = {
  describe: (preview: RoutineDisablePreviewResult): string =>
    `Disable routine ${preview.routineId} "${preview.name}" at revision ${preview.expectedRevision}. It fires no more Sessions and cannot be resumed.\n`,
  question: "Disable this routine for good?",
};

/** The confirmation fields of a disable preview; the routine name is preview-side. */
const disableConfirmation = (preview: object) =>
  confirmParameters(routineDisableConfirmParametersSchema, preview, ["name"]);

/** The disable options and how this run confirms; a piped preview names the routine, so no ID. */
const readDisable = (tokens: readonly string[], context: CommandContext) => {
  const parsed = parseOptions(
    tokens,
    ROUTINE_TRANSITION_OPTIONS,
    new Set(TWO_PHASE_FLAGS),
  );
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
  return { mode, parsed };
};

/**
 * `maia routine disable <routine-id>`: the Node previews the routine, then a
 * person confirms, or `--confirm-stdin` confirms a piped preview.
 */
export const runRoutineDisable = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { mode, parsed } = readDisable(tokens, context);
    const { confirmRoutineDisable, previewRoutineDisable } =
      context.dependencies;
    if (
      confirmRoutineDisable === undefined ||
      previewRoutineDisable === undefined
    )
      return yield* new CliArgumentError("Routine disable is unavailable.");
    return yield* runTwoPhase({
      confirm: (preview) =>
        Effect.flatMap(disableConfirmation(preview), confirmRoutineDisable),
      context,
      mode,
      preview: () =>
        Effect.flatMap(
          readRoutineTransitionInput(parsed),
          previewRoutineDisable,
        ),
      prompt: DISABLE_PROMPT,
      writeConfirm: (result) => write(result, context),
      writePreview: (result) => write(result, context),
    });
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
