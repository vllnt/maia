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

const CHANGE: OptionSpec = {
  ...NONE,
  allowed: new Set(["--command-id", "--expected-revision"]),
};

/** The options each command takes; `goal set` also takes `--dod`, which repeats. */
export const GOAL_OPTIONS = {
  clear: CHANGE,
  mark: {
    ...NONE,
    allowed: new Set(["--command-id", "--evidence", "--expected-revision"]),
  },
  set: {
    ...NONE,
    allowed: new Set(["--budget-turns", "--command-id", "--file"]),
  },
  show: NONE,
  transition: CHANGE,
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

const DOD_VALUE_MISSING = "Option '--dod' requires a value.";

type DodScan = {
  readonly lines: readonly string[];
  readonly pending: boolean;
  readonly rest: readonly string[];
};

const scanDod = (scan: DodScan, token: string): DodScan => {
  if (scan.pending) {
    if (token.startsWith("--")) throw new CliArgumentError(DOD_VALUE_MISSING);
    return { ...scan, lines: [...scan.lines, token], pending: false };
  }
  if (token === "--dod") return { ...scan, pending: true };
  return token.startsWith("--dod=")
    ? { ...scan, lines: [...scan.lines, token.slice("--dod=".length)] }
    : { ...scan, rest: [...scan.rest, token] };
};

/**
 * The `--dod` lines in order, and the other tokens. A line may hold a comma,
 * so this reads them before the shared parser, which joins a repeated option
 * with one.
 */
const takeDodLines = (tokens: readonly string[]) => {
  const scan = tokens.reduce(scanDod, { lines: [], pending: false, rest: [] });
  if (scan.pending) throw new CliArgumentError(DOD_VALUE_MISSING);
  return scan;
};

const readBudgetTurns = (value: string | undefined) => {
  if (value === undefined) return;
  if (!/^[1-9]\d{0,8}$/u.test(value))
    throw new CliArgumentError(
      "Option '--budget-turns' must be a positive integer.",
    );
  return { limit: Number(value), unit: "turns" as const };
};

/** `goal set <session-id> [--file <path>] [--dod <line>...] [--budget-turns <n>] [--command-id <id>]`. */
export const readGoalSet = (tokens: readonly string[]) => {
  const { lines, rest } = takeDodLines(tokens);
  const { options, positionals } = parseOptionsWith(rest, GOAL_OPTIONS.set);
  requirePositionals(positionals, 1);
  const budget = readBudgetTurns(options.get("--budget-turns"));
  return {
    ...(budget === undefined ? {} : { budget }),
    commandId: options.get("--command-id"),
    ...(lines.length === 0 ? {} : { dod: lines }),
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

/** `goal mark <session-id> <line> --evidence <reference> [--expected-revision <revision>] [--command-id <id>]`. */
export const readGoalMark = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(tokens, GOAL_OPTIONS.mark);
  requirePositionals(positionals, 2);
  const line = positionals[1] ?? "";
  if (!/^[1-9]\d{0,2}$/u.test(line))
    throw new CliArgumentError(
      "The line must be a definition-of-done line number, from 1.",
    );
  const evidence = options.get("--evidence");
  if (evidence === undefined)
    throw new CliArgumentError("Option '--evidence' is required.");
  return {
    commandId: options.get("--command-id"),
    evidence,
    line: Number(line),
    revision: optionalRevision(options),
    sessionId: positionals[0] ?? "",
  };
};

/** `goal transition <session-id> <state> [--expected-revision <revision>] [--command-id <id>]`. */
export const readGoalTransition = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(
    tokens,
    GOAL_OPTIONS.transition,
  );
  requirePositionals(positionals, 2);
  return {
    commandId: options.get("--command-id"),
    revision: optionalRevision(options),
    sessionId: positionals[0] ?? "",
    state: positionals[1] ?? "",
  };
};
