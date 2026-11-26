import {
  routineCreateConfirmParametersSchema,
  routineCreatePreviewParametersSchema,
  routineDisableConfirmParametersSchema,
  type RoutineDisablePreviewResult,
  type RoutineListResult,
  routineRunConfirmParametersSchema,
  type RoutineRunPreviewResult,
  type RoutineTransitionParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  contextOfNode,
  listEach,
  onHolder,
  onInputHolder,
  writeMerged,
} from "../address-space/index.js";
import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  parseOptions,
  readInputMode,
  readPipedPreview,
  readTwoPhaseMode,
  requirePositionals,
  runInputTwoPhase,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  writeNodeResult,
} from "../command-line/index.js";
import { mergeLists } from "../fleet/index.js";
import type {
  CliNodeEffect,
  CliNodeResult,
  ParameterSchema,
} from "../local-node/index.js";

import { importRoutines } from "./import.js";
import {
  readRoutineList,
  readRoutineRuns,
  readRoutineShow,
  readRoutineTransition,
  readRoutineTransitionInput,
  ROUTINE_TRANSITION_OPTIONS,
} from "./input.js";
import {
  formatRoutineList,
  formatRoutineResult,
  type RoutineResult,
} from "./output/index.js";
import { runTriggerAdd } from "./trigger/index.js";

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

const missing = () => Effect.die(new Error("Missing routine client."));

/**
 * `maia routine list`: one Node's routines as before, or, without `--node`,
 * `--project` and with remote Nodes, every Node's, each labeled with its
 * Node. A Project's routines are on the Node its route chose.
 */
export const runRoutineList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readRoutineList(tokens);
    if (input.projectId !== undefined)
      return yield* run(
        context.dependencies.listRoutines,
        Effect.succeed(input),
        context,
      );
    return yield* listEach<RoutineListResult>(context, {
      merged: (answers) =>
        writeMerged(
          context,
          {
            command: "routine.list",
            result: { ...mergeLists(answers), method: "routine.list" },
          },
          formatRoutineList,
        ),
      paged: input.afterCursor !== undefined,
      read: (dependencies) => dependencies.listRoutines?.(input) ?? missing(),
      sole: (result) => write(result, context),
    });
  });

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

/**
 * `maia routine runs [<routine-id>]`: one routine's fires, or those of every
 * routine on the Node, newest first. A routine ID runs on the Node that holds it.
 */
export const runRoutineRuns = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    run(
      context.dependencies.listRoutineRuns,
      Effect.succeed(readRoutineRuns(tokens)),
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

/** The two phases of a previewed change, as the Node a call runs on supplies them. */
type Phases<TPreview extends Previewed, TParameters> = {
  readonly confirm?: (parameters: TParameters) => CliNodeEffect<RoutineResult>;
  readonly preview?: (
    input: RoutineTransitionParameters,
  ) => CliNodeEffect<TPreview>;
};

/** A change the Node previews and a person confirms, and what they read first. */
type PreviewedChange<
  TPreview extends Previewed,
  TParameters extends { readonly routineId: string },
> = {
  readonly describe: (preview: TPreview) => string;
  readonly phases: (context: CommandContext) => Phases<TPreview, TParameters>;
  readonly question: string;
  readonly schema: ParameterSchema<TParameters>;
  readonly verb: string;
};

/**
 * Confirms a piped preview on the Node that holds the routine it names: the
 * routine ID arrives on standard input, so no route sees it.
 */
const confirmPiped = <
  TPreview extends Previewed,
  TParameters extends { readonly routineId: string },
>(
  context: CommandContext,
  change: PreviewedChange<TPreview, TParameters>,
): CommandEffect =>
  Effect.flatMap(
    Effect.flatMap(readPipedPreview(context), (value) =>
      confirmParameters(change.schema, value, ["name"]),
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
>(
  tokens: readonly string[],
  context: CommandContext,
  change: PreviewedChange<TPreview, TParameters>,
): CommandEffect =>
  Effect.gen(function* () {
    const { mode, parsed } = readPreviewed(tokens, context);
    if (mode === "confirm-stdin") return yield* confirmPiped(context, change);
    const { schema, verb } = change;
    const { confirm, preview } = change.phases(context);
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

/** A routine input routes by the Project its fires start Sessions in. */
const ROUTINE_INPUT_ROUTE = {
  idOf: (input: object): unknown => {
    const template: unknown = Reflect.get(input, "template");
    return typeof template === "object" && template !== null
      ? Reflect.get(template, "projectId")
      : undefined;
  },
  kind: "project",
} as const;

/**
 * `maia routine create`: the schedule arrives on standard input and a preview
 * binds it. Both phases run on the Node that holds the input's Project.
 */
export const runRoutineCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() => {
    readInputMode(tokens);
    return onInputHolder(context, ROUTINE_INPUT_ROUTE, (bound) =>
      runInputTwoPhase({
        confirm: bound.dependencies.confirmRoutineCreate,
        confirmSchema: routineCreateConfirmParametersSchema,
        context: bound,
        label: "routine input",
        preview: bound.dependencies.previewRoutineCreate,
        previewOnly: ["nextFires", "precheckDigest", "routineId"],
        previewSchema: routineCreatePreviewParametersSchema,
        tokens,
        write: (result) => write(result, bound),
      }),
    );
  });

/**
 * `maia routine import <path>...`: the import, binding a file's `host` to the
 * Node the address space knows by that name.
 */
export const runRoutineImport = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  importRoutines(tokens, context, (name) => contextOfNode(context, name));

/** A piped trigger preview names its routine, so `--confirm-stdin` runs on the Node that holds it. */
const TRIGGER_INPUT_ROUTE = {
  idOf: (input: object): unknown => Reflect.get(input, "routineId"),
  kind: "routine",
} as const;

/** `maia routine trigger add`: the trigger folder parses and confirms; this layer routes a piped preview. */
export const runRoutineTriggerAdd = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runTriggerAdd(tokens, context, (run) =>
    onInputHolder(context, TRIGGER_INPUT_ROUTE, run),
  );
