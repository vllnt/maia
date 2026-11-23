import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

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

/** The pause or resume input. */
export const readRoutineTransition = (tokens: readonly string[]) =>
  readRoutineTransitionInput(parseOptions(tokens, ROUTINE_TRANSITION_OPTIONS));
