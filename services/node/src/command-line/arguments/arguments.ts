import { isAbsolute } from "node:path";

import type { ProtocolError } from "@maiaos/protocol";

import {
  COMMAND_GROUPS,
  groupAskingHelp,
  jsonAfterGroup,
} from "../help/index.js";
import { type NodeCliIo, writeError } from "../output/index.js";
import {
  INVALID_PROFILE_MESSAGE,
  isProfileName,
} from "../profile-name/index.js";

const MAX_ARGUMENT_COUNT = 8;
const MAX_ARGUMENT_LENGTH = 256;

export type DesktopArguments = {
  readonly bootstrapChannel?: true;
  readonly command: "desktop";
  /** `--error-file`: where a start that fails also writes its `--json` error line. */
  readonly errorFile?: string;
  readonly json: boolean;
  readonly profile?: string;
};

export type StateCheckArguments = {
  readonly command: "state-check";
  readonly json: boolean;
  readonly profile?: string;
};

export type ParsedArguments =
  | DesktopArguments
  | StateCheckArguments
  | { readonly command: "help" | "version"; readonly json: boolean };

const BOOTSTRAP_CHANNEL_OPTION = "--bootstrap-channel";
const ERROR_FILE_OPTION = "--error-file";
const HELP_ALIASES = new Set(["help", "--help", "-h"]);
const VERSION_ALIASES = new Set(["version", "--version", "-v"]);

export const argumentError = (message: string): ProtocolError => ({
  code: "invalid_argument",
  message,
  retryable: false,
});

/** A word of the command line, safe to print: control characters replaced. */
const printable = (word: string): string => word.replaceAll(/[\p{C}]/gu, "�");

const commandError = (command: string): ProtocolError => ({
  code: "command_not_implemented",
  message: `Command '${printable(command)}' is not implemented.`,
  retryable: false,
});

const EXTRA_ARGUMENTS =
  "The start, help and version forms accept no additional arguments.";
const START_ALIAS = "--desktop";

export const validateArguments = (
  arguments_: readonly string[],
): ProtocolError | undefined => {
  if (arguments_.length > MAX_ARGUMENT_COUNT) {
    return argumentError(
      `At most ${String(MAX_ARGUMENT_COUNT)} arguments are allowed.`,
    );
  }
  if (arguments_.some((argument) => argument.length > MAX_ARGUMENT_LENGTH)) {
    return argumentError(
      `Arguments must be at most ${String(MAX_ARGUMENT_LENGTH)} characters.`,
    );
  }
  return undefined;
};

const invalidProfileError = (): ProtocolError =>
  argumentError(INVALID_PROFILE_MESSAGE);

const parseStateCheck = (
  arguments_: readonly string[],
  json: boolean,
): ProtocolError | StateCheckArguments | undefined => {
  const [command, subcommand, option, profile, ...extra] = arguments_;
  if (command !== "state") return undefined;
  if (subcommand !== "check") {
    return argumentError(
      "Use 'maia-node state check [--profile <name>] [--json]'.",
    );
  }
  if (option === undefined) {
    return { command: "state-check", json };
  }
  if (option !== "--profile" || extra.length > 0) {
    return argumentError(
      "State check accepts only '--profile <name>' and '--json', each once.",
    );
  }
  if (profile === undefined) {
    return argumentError("Option '--profile' requires a profile name.");
  }
  return isProfileName(profile)
    ? { command: "state-check", json, profile }
    : invalidProfileError();
};

/**
 * `--profile` beside a word that is not the start. Before the word it may
 * belong to a command that takes it after itself (`state check --profile`),
 * so the refusal names the position; after the word it names the word.
 */
const profileBeside = (word: string, follows: boolean): ProtocolError =>
  argumentError(
    follows
      ? `Option '--profile' cannot come before '${printable(word)}'; put it after the command.`
      : `Option '--profile' starts the Node and cannot be used with '${printable(word)}'.`,
  );

const parseDesktopProfile = (
  arguments_: readonly string[],
  json: boolean,
): DesktopArguments | ProtocolError | undefined => {
  const profileCount = arguments_.filter(
    (value) => value === "--profile",
  ).length;
  if (profileCount === 0) return undefined;
  if (profileCount > 1)
    return argumentError("Option '--profile' may be used only once.");
  const profileIndex = arguments_.indexOf("--profile");
  const profile = arguments_[profileIndex + 1];
  if (profile === undefined)
    return argumentError("Option '--profile' requires a profile name.");
  if (!isProfileName(profile)) return invalidProfileError();
  const commands = arguments_.filter(
    (_, index) => index !== profileIndex && index !== profileIndex + 1,
  );
  const other = commands.find((word) => word !== START_ALIAS);
  if (other !== undefined)
    return profileBeside(other, arguments_.indexOf(other) > profileIndex);
  return commands.length > 1
    ? argumentError(EXTRA_ARGUMENTS)
    : { command: "desktop", json, profile };
};

const parseCommand = (
  commands: readonly string[],
  json: boolean,
): ParsedArguments | ProtocolError => {
  const optioned =
    parseStateCheck(commands, json) ?? parseDesktopProfile(commands, json);
  if (optioned !== undefined) return optioned;
  if (commands.length > 1) return argumentError(EXTRA_ARGUMENTS);
  const command = commands[0];
  if (command === undefined || command === START_ALIAS) {
    return { command: "desktop", json };
  }
  if (HELP_ALIASES.has(command)) {
    return { command: "help", json };
  }
  if (VERSION_ALIASES.has(command)) {
    return { command: "version", json };
  }
  return command.startsWith("-")
    ? argumentError(`Unknown option '${printable(command)}'.`)
    : commandError(command);
};

export const isProtocolError = (
  parsed: ParsedArguments | ProtocolError,
): parsed is ProtocolError => "code" in parsed;

type ErrorFileOption = {
  readonly errorFile?: string;
  readonly rest: readonly string[];
};

/** Takes `--error-file <path>` out of the arguments; the path must be absolute. */
const takeErrorFile = (
  arguments_: readonly string[],
): ErrorFileOption | ProtocolError => {
  const index = arguments_.indexOf(ERROR_FILE_OPTION);
  if (index === -1) return { rest: arguments_ };
  if (arguments_.lastIndexOf(ERROR_FILE_OPTION) !== index)
    return argumentError(
      `Option '${ERROR_FILE_OPTION}' may be used only once.`,
    );
  const errorFile = arguments_[index + 1];
  if (errorFile === undefined || !isAbsolute(errorFile))
    return argumentError(
      `Option '${ERROR_FILE_OPTION}' requires an absolute file path.`,
    );
  return {
    errorFile,
    rest: arguments_.filter((_, at) => at !== index && at !== index + 1),
  };
};

const withErrorFile = (
  parsed: ParsedArguments | ProtocolError,
  errorFile: string | undefined,
): ParsedArguments | ProtocolError => {
  if (errorFile === undefined || isProtocolError(parsed)) return parsed;
  return parsed.command === "desktop"
    ? { ...parsed, errorFile }
    : argumentError(
        `Option '${ERROR_FILE_OPTION}' may be used only when starting the Node.`,
      );
};

const parseOptions = (
  arguments_: readonly string[],
): ParsedArguments | ProtocolError => {
  const jsonCount = arguments_.filter((value) => value === "--json").length;
  if (jsonCount > 1)
    return argumentError("Option '--json' may be used only once.");
  const channelCount = arguments_.filter(
    (value) => value === BOOTSTRAP_CHANNEL_OPTION,
  ).length;
  if (channelCount > 1)
    return argumentError(
      `Option '${BOOTSTRAP_CHANNEL_OPTION}' may be used only once.`,
    );
  const parsed = parseCommand(
    arguments_.filter(
      (value) => value !== "--json" && value !== BOOTSTRAP_CHANNEL_OPTION,
    ),
    jsonCount === 1,
  );
  if (channelCount === 0 || isProtocolError(parsed)) return parsed;
  return parsed.command === "desktop"
    ? { ...parsed, bootstrapChannel: true }
    : argumentError(
        `Option '${BOOTSTRAP_CHANNEL_OPTION}' may be used only when starting the Node.`,
      );
};

export const parseArguments = (
  arguments_: readonly string[],
): ParsedArguments | ProtocolError => {
  const taken = takeErrorFile(arguments_);
  return "rest" in taken
    ? withErrorFile(parseOptions(taken.rest), taken.errorFile)
    : taken;
};

/**
 * The `--profile` a command line gives this process, as typed: the Node
 * start's or `state check`'s, even a name the naming rule refuses, so the
 * start refuses it before reading any config. A command group's
 * `--profile`, such as `remote install --profile <name>`, names the group's
 * target, so it gives none.
 */
export const ownProfileOption = (
  given: readonly string[],
): string | undefined => {
  const arguments_ = jsonAfterGroup(given);
  const first = arguments_[0] ?? "";
  const own =
    first === "" ||
    first.startsWith("-") ||
    (first === "state" && arguments_[1] === "check");
  const flag = own ? arguments_.indexOf("--profile") : -1;
  return flag === -1 ? undefined : (arguments_[flag + 1] ?? "");
};

/**
 * Whether `runNodeCli` refuses the start's or `state check`'s command line,
 * such as an invalid or repeated `--profile`: the process then reads no
 * config and reports the refusal alone. A command group parses its own.
 */
export const refusesOwnCommandLine = (given: readonly string[]): boolean => {
  const arguments_ = jsonAfterGroup(given);
  const first = arguments_[0] ?? "";
  if (first !== "state" && COMMAND_GROUPS.has(first)) return false;
  return !("command" in parseArguments(arguments_));
};

/** The refusal of a profile name the naming rule refuses, as JSON under `--json`. */
export const writeInvalidProfile = (
  arguments_: readonly string[],
  io: NodeCliIo,
): void => {
  writeError(invalidProfileError(), arguments_.includes("--json"), io);
};

/** The group whose help a bounded command line asks for, if any. */
export const helpGroupOf = (
  arguments_: readonly string[],
): string | undefined =>
  validateArguments(arguments_) === undefined
    ? groupAskingHelp(arguments_)
    : undefined;

/**
 * Whether a command line prints help or the version and nothing else: top-level help and
 * version, and a group's help. Such a command reads no settings, so a broken
 * `config.toml` never blocks it.
 */
export const isInformationalCommand = (given: readonly string[]): boolean => {
  const arguments_ = jsonAfterGroup(given);
  if (helpGroupOf(arguments_) !== undefined) return true;
  if (
    COMMAND_GROUPS.has(arguments_[0] ?? "") ||
    validateArguments(arguments_) !== undefined
  )
    return false;
  const parsed = parseArguments(arguments_);
  return (
    !isProtocolError(parsed) &&
    (parsed.command === "help" || parsed.command === "version")
  );
};
