import { routineUpdatePreviewParametersSchema } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  decodeJsonText,
  type ParsedOptions,
  parseOptions,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";
import { readTextFile } from "../text-input/index.js";

const STATES = ["active", "disabled", "paused"] as const;

const readState = (value: string | undefined) => {
  if (value === undefined) return {};
  const state = STATES.find((candidate) => candidate === value);
  if (state === undefined)
    throw new CliArgumentError(
      "Option '--state' must be 'active', 'paused' or 'disabled'.",
    );
  return { state };
};

export const readRoutineList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--project", "--state"]),
  );
  requirePositionals(parsed.positionals, 0);
  const afterCursor = parsed.options.get("--after");
  const projectId = parsed.options.get("--project");
  return {
    limit: readPageSize(parsed.options.get("--limit")),
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...(projectId === undefined ? {} : { projectId }),
    ...readState(parsed.options.get("--state")),
  };
};

export const readRoutineShow = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1);
  return { routineId: parsed.positionals[0] ?? "" };
};

/** `routine runs [<routine-id>] [--limit] [--after]`: one routine's fires, or every routine's on the Node. */
export const readRoutineRuns = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
  const [routineId] = parsed.positionals;
  if (routineId !== undefined) requirePositionals(parsed.positionals, 1);
  const afterCursor = parsed.options.get("--after");
  return {
    limit: readPageSize(parsed.options.get("--limit")),
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...(routineId === undefined ? {} : { routineId }),
  };
};

/** The options of a routine change: the revision the caller read and an optional command ID. */
export const ROUTINE_TRANSITION_OPTIONS: ReadonlySet<string> = new Set([
  "--command-id",
  "--expected-revision",
]);

/** A change's input with its command ID: the caller's, or a fresh one. */
export const readRoutineTransitionInput = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({
      commandId,
      expectedRevision,
      routineId: parsed.positionals[0] ?? "",
    }),
  );
};

/** The options that name a field of an update. */
const UPDATE_FIELD_OPTIONS = [
  "--agent",
  "--prompt",
  "--prompt-file",
  "--schedule",
] as const;

/** The options of an update: a change's, and those that name a field. */
export const ROUTINE_UPDATE_OPTIONS: ReadonlySet<string> = new Set([
  ...ROUTINE_TRANSITION_OPTIONS,
  ...UPDATE_FIELD_OPTIONS,
]);

/** The new prompt: `--prompt` as typed, or the text of `--prompt-file` with no byte changed. */
const readPrompt = (
  options: ParsedOptions["options"],
): Effect.Effect<string | undefined, CliArgumentError> => {
  const text = options.get("--prompt");
  const file = options.get("--prompt-file");
  if (text !== undefined && file !== undefined)
    return Effect.fail(
      new CliArgumentError("Use one of '--prompt' or '--prompt-file'."),
    );
  return file === undefined
    ? Effect.succeed(text)
    : readTextFile(file, "--prompt-file");
};

const invalidSchedule = () =>
  new CliArgumentError(
    "Option '--schedule' takes the schedule as JSON, as a routine input names it.",
  );

/** The new schedule: the JSON object a routine input names as `schedule`. */
const readSchedule = (
  value: string | undefined,
): Effect.Effect<unknown, CliArgumentError> =>
  value === undefined ? Effect.void : decodeJsonText(value, invalidSchedule);

/** An absent option names no field, so the routine keeps that field. */
const named = (fields: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );

/**
 * An update's input: the change's, and each field an option names. The
 * protocol schema checks the values here, so a field the Node would refuse
 * reaches no Node.
 */
export const readRoutineUpdateInput = (parsed: ParsedOptions) =>
  Effect.gen(function* () {
    const target = yield* readRoutineTransitionInput(parsed);
    const given = UPDATE_FIELD_OPTIONS.filter((option) =>
      parsed.options.has(option),
    );
    if (given.length === 0)
      return yield* new CliArgumentError(
        "Name what to change: '--prompt' or '--prompt-file', '--schedule' or '--agent'.",
      );
    const input = routineUpdatePreviewParametersSchema.safeParse({
      ...target,
      ...named({
        agentId: parsed.options.get("--agent"),
        prompt: yield* readPrompt(parsed.options),
        schedule: yield* readSchedule(parsed.options.get("--schedule")),
      }),
    });
    return input.success
      ? input.data
      : yield* new CliArgumentError(
          `The update is invalid: check ${given.map((option) => `'${option}'`).join(", ")}.`,
        );
  });

/** The options of a move: a change's, and the Project the routine goes to. */
export const ROUTINE_MOVE_OPTIONS: ReadonlySet<string> = new Set([
  ...ROUTINE_TRANSITION_OPTIONS,
  "--project",
]);

/** A move's input: the change's, and the destination Project. */
export const readRoutineMoveInput = (parsed: ParsedOptions) =>
  Effect.gen(function* () {
    const target = yield* readRoutineTransitionInput(parsed);
    const projectId = parsed.options.get("--project");
    return projectId === undefined
      ? yield* new CliArgumentError("Option '--project' is required.")
      : { ...target, projectId };
  });

/** The pause or resume input. */
export const readRoutineTransition = (tokens: readonly string[]) =>
  readRoutineTransitionInput(parseOptions(tokens, ROUTINE_TRANSITION_OPTIONS));
