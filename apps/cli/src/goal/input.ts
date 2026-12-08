import {
  CliArgumentError,
  type OptionSpec,
  parseOptionsWith,
  readOptionalRevision,
  readPageSize,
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

/** The options each command takes; `goal set` and `goal update` also take `--dod` and `--check`, which repeat. */
export const GOAL_OPTIONS = {
  clear: CHANGE,
  list: { ...NONE, allowed: new Set(["--limit", "--project", "--state"]) },
  mark: {
    ...NONE,
    allowed: new Set(["--command-id", "--evidence", "--expected-revision"]),
  },
  set: {
    ...NONE,
    allowed: new Set(["--budget-turns", "--command-id", "--file"]),
  },
  show: { ...NONE, allowed: new Set(["--history"]) },
  transition: CHANGE,
  update: {
    ...NONE,
    allowed: new Set(["--command-id", "--file", "--expected-revision"]),
  },
} satisfies Record<string, OptionSpec>;

/** One definition-of-done line: its text and the command that checks it, when one does. */
export type DodLine = { readonly run?: string; readonly text: string };

type DodOption = "--check" | "--dod";

type DodScan = {
  readonly lines: readonly DodLine[];
  readonly pending?: DodOption;
  readonly rest: readonly string[];
};

const valueMissing = (option: DodOption) =>
  new CliArgumentError(`Option '${option}' requires a value.`);

/** Adds a `--dod` line, or gives the line before it its `--check`. */
const takeValue = (
  scan: DodScan,
  option: DodOption,
  value: string,
): DodScan => {
  if (option === "--dod")
    return { ...scan, lines: [...scan.lines, { text: value }] };
  const last = scan.lines.at(-1);
  if (last === undefined || last.run !== undefined)
    throw new CliArgumentError(
      "Option '--check' names the command that checks the '--dod' line before it, once.",
    );
  return {
    ...scan,
    lines: [...scan.lines.slice(0, -1), { ...last, run: value }],
  };
};

const DOD_OPTIONS: readonly DodOption[] = ["--dod", "--check"];

const scanDod = (scan: DodScan, token: string): DodScan => {
  const { pending, rest } = scan;
  if (pending !== undefined) {
    if (token.startsWith("--")) throw valueMissing(pending);
    return takeValue({ ...scan, pending: undefined }, pending, token);
  }
  const option = DOD_OPTIONS.find(
    (name) => token === name || token.startsWith(`${name}=`),
  );
  if (option === undefined) return { ...scan, rest: [...rest, token] };
  return token === option
    ? { ...scan, pending: option }
    : takeValue(scan, option, token.slice(option.length + 1));
};

/**
 * The `--dod` lines in order, each with the `--check` after it, and the other
 * tokens. A line or a command may hold a comma, so this reads them before the
 * shared parser, which joins a repeated option with one.
 */
export const takeDodLines = (tokens: readonly string[]) => {
  const scan = tokens.reduce(scanDod, { lines: [], rest: [] });
  if (scan.pending !== undefined) throw valueMissing(scan.pending);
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

/** `goal set <session-id> [--file <path>] [--dod <line>...] [--check <command>...] [--budget-turns <n>] [--command-id <id>]`. */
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

const readHistory = (value: string | undefined) => {
  if (value === undefined) return;
  if (!/^(?:[1-9]|1[0-6])$/u.test(value))
    throw new CliArgumentError(
      "Option '--history' must be a count of versions from 1 to 16.",
    );
  return Number(value);
};

/** `goal show <session-id> [--history <n>]`. */
export const readGoalShow = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(tokens, GOAL_OPTIONS.show);
  requirePositionals(positionals, 1);
  const history = readHistory(options.get("--history"));
  return {
    ...(history === undefined ? {} : { history }),
    sessionId: positionals[0] ?? "",
  };
};

/** The most goals one `goal.list` read returns. */
const MAX_GOAL_LIST = 50;

/** `goal list --project <project-id> [--state <state>] [--limit <1..50>]`; the SDK schema checks the state. */
export const readGoalList = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(tokens, GOAL_OPTIONS.list);
  requirePositionals(positionals, 0);
  const projectId = options.get("--project");
  if (projectId === undefined)
    throw new CliArgumentError("Option '--project' is required.");
  const limit = options.get("--limit");
  const state = options.get("--state");
  return {
    ...(limit === undefined
      ? {}
      : { limit: readPageSize(limit, MAX_GOAL_LIST) }),
    projectId,
    ...(state === undefined ? {} : { state }),
  };
};

/** `goal update <session-id> [--file <path>] [--dod <line>...] [--check <command>...] [--expected-revision <revision>] [--command-id <id>]`. */
export const readGoalUpdate = (tokens: readonly string[]) => {
  const { lines, rest } = takeDodLines(tokens);
  const { options, positionals } = parseOptionsWith(rest, GOAL_OPTIONS.update);
  requirePositionals(positionals, 1);
  return {
    commandId: options.get("--command-id"),
    ...(lines.length === 0 ? {} : { dod: lines }),
    file: options.get("--file"),
    revision: readOptionalRevision(options),
    sessionId: positionals[0] ?? "",
  };
};

/** `goal clear <session-id> [--expected-revision <revision>] [--command-id <id>]`. */
export const readGoalClear = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptionsWith(tokens, GOAL_OPTIONS.clear);
  requirePositionals(positionals, 1);
  return {
    commandId: options.get("--command-id"),
    revision: readOptionalRevision(options),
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
    revision: readOptionalRevision(options),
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
    revision: readOptionalRevision(options),
    sessionId: positionals[0] ?? "",
    state: positionals[1] ?? "",
  };
};
