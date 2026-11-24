import {
  CliArgumentError,
  type OptionSpec,
  parseOptionsWith,
  readRevisionOption,
  requirePositionals,
} from "../command-line/input/index.js";

const NONE: OptionSpec = {
  allowed: new Set(),
  allowedFlags: new Set(),
  repeatable: new Set(),
};

/** The options each command takes. */
export const GOAL_OPTIONS = {
  clear: { ...NONE, allowed: new Set(["--command-id", "--expected-revision"]) },
  set: { ...NONE, allowed: new Set(["--command-id", "--file"]) },
  show: NONE,
  update: {
    ...NONE,
    allowed: new Set(["--command-id", "--file", "--expected-revision"]),
  },
} satisfies Record<string, OptionSpec>;

/**
 * The revision to replace, when given. A retry with `--command-id` must name
 * the revision of its first attempt: a revision read again would be the one
 * that attempt wrote, and the Node would refuse the retry as other input.
 */
const optionalRevision = (options: ReadonlyMap<string, string>) => {
  const value = options.get("--expected-revision");
  if (value === undefined && options.has("--command-id"))
    throw new CliArgumentError(
      "Option '--command-id' needs '--expected-revision' with the revision of the first attempt.",
    );
  return value === undefined
    ? undefined
    : readRevisionOption(value, "--expected-revision");
};

/** `goal set <session-id> [--file <path>] [--command-id <id>]`. */
export const readGoalSet = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(tokens, GOAL_OPTIONS.set);
  requirePositionals(positionals, 1);
  return {
    commandId: options.get("--command-id"),
    file: options.get("--file"),
    sessionId: positionals[0] ?? "",
  };
};

/** `goal show <session-id>`. */
export const readGoalShow = (tokens: readonly string[]) => {
  const { positionals } = parseOptionsWith(tokens, GOAL_OPTIONS.show);
  requirePositionals(positionals, 1);
  return { sessionId: positionals[0] ?? "" };
};

/** `goal update <session-id> [--file <path>] [--expected-revision <revision>] [--command-id <id>]`. */
export const readGoalUpdate = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    GOAL_OPTIONS.update,
  );
  requirePositionals(positionals, 1);
  return {
    commandId: options.get("--command-id"),
    file: options.get("--file"),
    revision: optionalRevision(options),
    sessionId: positionals[0] ?? "",
  };
};

/** `goal clear <session-id> [--expected-revision <revision>] [--command-id <id>]`. */
export const readGoalClear = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(tokens, GOAL_OPTIONS.clear);
  requirePositionals(positionals, 1);
  return {
    commandId: options.get("--command-id"),
    revision: optionalRevision(options),
    sessionId: positionals[0] ?? "",
  };
};
