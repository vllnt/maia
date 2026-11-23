import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { CliIo } from "../command-line/emit/index.js";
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
 * How much of a file or standard input the CLI reads before it refuses. It
 * protects this process alone: the protocol schema owns the limit of a goal's
 * text and names it when the text is over.
 */
const READ_LIMIT_BYTES = 1024 * 1024;
const STDIN_CHUNKS = 1024;
/** `--file -` names standard input, as in most commands. */
const STDIN = "-";

const unreadable = () =>
  new CliArgumentError("Option '--file' must name a readable file.");

/** Reads a goal file: a regular, UTF-8 file within the read limit. A usage error names no path. */
const readGoalFile = (path: string): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File") return yield* unreadable();
    if (Number(info.size) > READ_LIMIT_BYTES)
      return yield* new CliArgumentError(
        `Option '--file' must name a file of at most ${String(READ_LIMIT_BYTES)} bytes.`,
      );
    const bytes = yield* fs.readFile(path);
    return yield* Effect.try({
      catch: () =>
        new CliArgumentError("Option '--file' must name a UTF-8 file."),
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    });
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(unreadable())),
    Effect.provide(NodeFileSystem.layer),
  );

/**
 * The goal's text, verbatim: from `--file`, or from standard input when
 * `--file -` says so or no `--file` appears and standard input is not a
 * terminal. It never prompts: a terminal and no `--file` is a usage error.
 */
export const readGoalText = (
  file: string | undefined,
  { stdin, stdinIsTerminal }: Pick<CliIo, "stdin" | "stdinIsTerminal">,
): Effect.Effect<string, CliArgumentError> => {
  if (file !== undefined && file !== STDIN) return readGoalFile(file);
  if (file === undefined && stdinIsTerminal === true)
    return Effect.fail(
      new CliArgumentError(
        "Give the goal with '--file <path>', or on standard input.",
      ),
    );
  return stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : stdin({
        label: "goal",
        maxBytes: READ_LIMIT_BYTES,
        maxChunks: STDIN_CHUNKS,
      });
};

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
