import {
  mergeNodePages,
  routineCreateConfirmParametersSchema,
  routineCreatePreviewParametersSchema,
  type RoutineListResult,
  type RoutineTransitionParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  contextOfNode,
  listEach,
  onInputHolder,
  writeMerged,
} from "../address-space/index.js";
import {
  type CliServices,
  type CommandContext,
  type CommandEffect,
  type ParsedOptions,
  parseOptions,
  readInputMode,
  readOptionalRevision,
  runInputTwoPhase,
  writeNodeResult,
} from "../command-line/index.js";
import {
  changeAtRevision,
  type CliNodeEffect,
  type CliNodeResult,
} from "../local-node/index.js";

import {
  readRoutineList,
  readRoutineRuns,
  readRoutineShow,
  readRoutineTransitionInput,
  ROUTINE_TRANSITION_OPTIONS,
  routineInputInvalid,
} from "./input.js";
import {
  formatRoutineList,
  formatRoutineResult,
  type RoutineResult,
} from "./output/index.js";
import { importRoutines } from "./portable/index.js";
import { runTriggerAdd } from "./trigger/index.js";

export const write = (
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
            result: { ...mergeNodePages(answers), method: "routine.list" },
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

/**
 * Sends `change` at the revision the command line names, or else at the one
 * `routine show` reads now, which replaces the stand-in of an input that names
 * none. A caller gives the `verb` when `routine <verb> <routine-id>` is the
 * whole command: the message after a moved revision then names it.
 */
export const atRevision =
  <TInput extends RoutineTransitionParameters, TValue>(
    change: (input: TInput) => CliNodeEffect<TValue>,
    { dependencies: { showRoutine } }: CommandContext,
    { options }: ParsedOptions,
  ) =>
  (input: TInput, verb?: string): CliNodeEffect<TValue> =>
    changeAtRevision(readOptionalRevision(options), {
      change: (expectedRevision) => change({ ...input, expectedRevision }),
      read: () => showRoutine?.({ routineId: input.routineId }) ?? missing(),
      ...(verb === undefined
        ? {}
        : { retry: `routine ${verb} ${input.routineId}` }),
      revisionOf: ({ routine }) => ({ ok: true, value: routine.revision }),
    });

/** A pause or a resume: one request, at the revision named or read. */
const transition = (
  tokens: readonly string[],
  context: CommandContext,
  verb: "pause" | "resume",
): CommandEffect =>
  Effect.suspend(() => {
    const parsed = parseOptions(tokens, ROUTINE_TRANSITION_OPTIONS);
    const operation = context.dependencies[`${verb}Routine`];
    const change =
      operation &&
      atRevision<RoutineTransitionParameters, RoutineResult>(
        operation,
        context,
        parsed,
      );
    return run(
      change && ((input: RoutineTransitionParameters) => change(input, verb)),
      readRoutineTransitionInput(parsed),
      context,
    );
  });

/** `maia routine pause <routine-id>`. */
export const runRoutinePause = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => transition(tokens, context, "pause");

/** `maia routine resume <routine-id>`. */
export const runRoutineResume = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => transition(tokens, context, "resume");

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
        invalidInput: routineInputInvalid,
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
