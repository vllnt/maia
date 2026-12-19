import { isAbsolute } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { ProtocolError } from "@maiaos/protocol";
import { Effect, FileSystem, type Layer, Option } from "effect";

import {
  runDesktopNode,
  type RunDesktopNodeOptions,
} from "../application/index.js";
import { installedReleaseManifest } from "../release/index.js";
import {
  parseRemoteCommandLine,
  REMOTE_USAGE,
  type RemotePlatform,
  remotePlatformLayer,
  runRemoteCommandLine,
} from "../remote/index.js";
import {
  type NodeRuntimeError,
  toProtocolError,
} from "../runtime/errors/index.js";
import type { NativeProcessHostReleaseIdentity } from "../runtime/process/resource/native-host/artifact/index.js";
import type { ServiceHost } from "../service/index.js";

import { INVALID_PROFILE_MESSAGE, isProfileName } from "./profile-name.js";
import {
  formatRelease,
  type NodeReleaseResult,
  parseReleaseCommandLine,
  readPipedConfirmation,
  RELEASE_USAGE,
  type ReleaseCommandLine,
  type ReleaseServices,
  releaseServicesLayer,
  runReleaseCommand,
} from "./release-command.js";
import {
  runServiceCommandLine,
  SERVICE_USAGE,
  type ServiceServices,
} from "./service-command.js";
import {
  checkState,
  formatStateCheck,
  type NodeStateCheckResult,
} from "./state-check.js";

const DEFAULT_PROFILE = "default";
const EXIT_SOFTWARE = 70;
const EXIT_TEMPORARY_FAILURE = 75;
const EXIT_USAGE = 64;
const MAX_ARGUMENT_COUNT = 8;
const MAX_ARGUMENT_LENGTH = 256;

export type NodeCliIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type NodeHelpResult = {
  readonly command: "help";
  readonly commands: readonly {
    readonly name:
      | "bridge"
      | "desktop"
      | "help"
      | "release"
      | "remote"
      | "service"
      | "state"
      | "version";
    readonly summary: string;
  }[];
  readonly name: "maia-node";
  readonly usage: readonly string[];
  readonly version: string;
};

export type NodeVersionResult = {
  readonly command: "version";
  /** The source commit a release build embeds; other builds have none. */
  readonly commit?: string;
  readonly name: "maia-node";
  readonly version: string;
};

export type NodeCliSuccessResult =
  NodeHelpResult | NodeReleaseResult | NodeStateCheckResult | NodeVersionResult;

export type NodeCliSuccessOutput = {
  readonly ok: true;
  readonly result: NodeCliSuccessResult;
};

export type NodeCliErrorOutput = {
  readonly error: ProtocolError;
  readonly ok: false;
};

export type NodeCliDependencies = {
  readonly startDesktop: (
    options: RunDesktopNodeOptions,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type RunNodeCliOptions = {
  /** The source commit a release build embeds; other builds have none. */
  readonly commit?: string;
  readonly dependencies?: NodeCliDependencies;
  readonly io: NodeCliIo;
  readonly nativeProcessHostIdentity?: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath?: string;
  /** The profile the start selected (`selectProfile`), for a command line without `--profile`. */
  readonly profile?: string;
  /** The Maia home `release` commands manage; `MAIA_HOME`, else `~/.maia`. */
  readonly releaseHome?: string;
  /** The `<os>-<arch>` `release install` checks; the running machine when absent. */
  readonly releasePlatform?: string;
  /** Files, child processes and downloads for `release`. */
  readonly releaseServices?: Layer.Layer<ReleaseServices>;
  /** Child processes, files and standard streams for `bridge` and `remote`. */
  readonly remotePlatform?: Layer.Layer<RemotePlatform>;
  readonly runtimeRootOverride?: string;
  /** The machine `service` works on; this one when absent. */
  readonly serviceHost?: ServiceHost;
  /** Files and the service manager for `service`. */
  readonly serviceServices?: Layer.Layer<ServiceServices>;
  readonly version: string;
};

type DesktopArguments = {
  readonly bootstrapChannel?: true;
  readonly command: "desktop";
  /** `--error-file`: where a start that fails also writes its `--json` error line. */
  readonly errorFile?: string;
  readonly json: boolean;
  readonly profile?: string;
};

type StateCheckArguments = {
  readonly command: "state-check";
  readonly json: boolean;
  readonly profile?: string;
};

type ParsedArguments =
  | DesktopArguments
  | StateCheckArguments
  | { readonly command: "help" | "version"; readonly json: boolean };

const BOOTSTRAP_CHANNEL_OPTION = "--bootstrap-channel";
const ERROR_FILE_OPTION = "--error-file";
const HELP_ALIASES = new Set(["help", "--help", "-h"]);
const VERSION_ALIASES = new Set(["version", "--version", "-v"]);

const HELP_USAGE = [
  "maia-node [--json] [--profile <name>] [--bootstrap-channel] [--error-file <path>]",
  "maia-node [--json] --help",
  "maia-node [--json] help",
  "maia-node [--json] --version",
  "maia-node [--json] version",
  "maia-node state check [--profile <name>] [--json]",
  ...RELEASE_USAGE,
  ...SERVICE_USAGE,
  ...REMOTE_USAGE,
] as const;

const HELP_COMMANDS = [
  {
    name: "bridge",
    summary:
      "Serve this host's Node API over standard input and output for one SSH session (the SSH stdio bridge).",
  },
  {
    name: "desktop",
    summary:
      "With no command, start the Node: the authenticated desktop-local node sidecar, with an optional runtime profile (not configuration). `--desktop` is the same start.",
  },
  { name: "help", summary: "Show the implemented command surface." },
  {
    name: "release",
    summary:
      "Install exact nightly or canary builds side by side, list them, and switch the selected one for a stopped profile (source candidate).",
  },
  {
    name: "remote",
    summary:
      "Probe a Linux host over SSH, install a pinned Node as a systemd user service, roll it back (swaps the release, never restores the database) or uninstall it.",
  },
  {
    name: "service",
    summary:
      "On macOS, install, show or remove the per-user background service that runs the installed Node of one profile (source candidate).",
  },
  {
    name: "state",
    summary:
      "Check offline whether this build can read a profile's data, without changing it (source candidate).",
  },
  { name: "version", summary: "Show the installed node package version." },
] as const;

const createHelpResult = (version: string): NodeHelpResult => ({
  command: "help",
  commands: HELP_COMMANDS,
  name: "maia-node",
  usage: HELP_USAGE,
  version,
});

/** The words that take commands of their own: `maia-node <group> <command> ...`. */
const COMMAND_GROUPS = new Set([
  "bridge",
  "release",
  "remote",
  "service",
  "state",
]);
const HELP_FLAGS = new Set(["--help", "-h"]);

/** The help of one command group: its own lines of the full help. */
const createGroupHelpResult = (
  version: string,
  group: string,
): NodeHelpResult => ({
  ...createHelpResult(version),
  commands: HELP_COMMANDS.filter(({ name }) => name === group),
  usage: HELP_USAGE.filter((line) => line.startsWith(`maia-node ${group} `)),
});

/**
 * The global `--json` before a command group belongs to the group's command:
 * `maia-node --json release status` reads as `maia-node release status --json`.
 */
const jsonAfterGroup = (arguments_: readonly string[]): readonly string[] =>
  arguments_[0] === "--json" && COMMAND_GROUPS.has(arguments_[1] ?? "")
    ? [...arguments_.slice(1), "--json"]
    : arguments_;

/** A group's commands, read off its usage lines: `maia-node release status ...` gives `status`. */
const groupCommands = (group: string): ReadonlySet<string> =>
  new Set(
    HELP_USAGE.filter((line) => line.startsWith(`maia-node ${group} `))
      .map((line) => line.split(" ")[2] ?? "")
      .filter((word) => /^[a-z]+$/u.test(word)),
  );

/**
 * The group `<group> --help` or `<group> <command> --help` asks about, with
 * `-h` for `--help` and at most one `--json`; any other shape is the group's
 * to parse and refuse.
 */
const groupAskingHelp = (arguments_: readonly string[]): string | undefined => {
  const [group, ...rest] = arguments_;
  if (group === undefined || !COMMAND_GROUPS.has(group)) return undefined;
  if (rest.filter((word) => word === "--json").length > 1) return undefined;
  const words = rest.filter((word) => word !== "--json");
  const [first, second] = words;
  const asks =
    words.length === 1
      ? HELP_FLAGS.has(first ?? "")
      : words.length === 2 &&
        groupCommands(group).has(first ?? "") &&
        HELP_FLAGS.has(second ?? "");
  return asks ? group : undefined;
};

const createVersionResult = (
  version: string,
  commit: string | undefined,
): NodeVersionResult => ({
  command: "version",
  ...(commit === undefined ? {} : { commit }),
  name: "maia-node",
  version,
});

const formatHumanHelp = (result: NodeHelpResult): string => {
  const commandLines = result.commands
    .map((command) => `  ${command.name.padEnd(9)}${command.summary}`)
    .join("\n");

  return `Maia Node ${result.version}

Usage:
  ${result.usage.join("\n  ")}

Implemented commands:
${commandLines}

Desktop-local lifecycle, readiness, status, and shutdown are implemented.
A remote Node runs as a systemd user service reached over the SSH stdio
bridge; it never listens beyond loopback. On Linux, \`maia-node remote install
--local\` installs the same managed service on this machine, with no SSH. On
macOS, \`maia-node service install\` runs the installed Node as a per-user
background service. A local background service for other systems remains
planned and unavailable.
`;
};

const formatHuman = (result: NodeCliSuccessResult): string => {
  if (result.command === "help") return formatHumanHelp(result);
  if (result.command === "state.check") return formatStateCheck(result);
  if (result.command === "version") return `${result.version}\n`;
  return formatRelease(result);
};

const writeSuccess = (
  result: NodeCliSuccessResult,
  json: boolean,
  io: NodeCliIo,
): void => {
  if (json) {
    io.stdout(`${JSON.stringify({ ok: true, result })}\n`);
    return;
  }
  io.stdout(formatHuman(result));
};

/** The longest message a protocol error holds (`protocolErrorSchema`). */
const MAX_ERROR_MESSAGE = 1024;

/**
 * The error with a message the protocol error schema accepts: the code for
 * an empty one, and a longer one cut to its first characters with `...`,
 * never between the two halves of a surrogate pair. A reader that decodes
 * the line, such as `maia node start` reading `--error-file`, drops an
 * error the schema refuses.
 */
const withValidMessage = (error: ProtocolError): ProtocolError => {
  const message = error.message === "" ? error.code : error.message;
  if (message.length <= MAX_ERROR_MESSAGE) return { ...error, message };
  const kept = message
    .slice(0, MAX_ERROR_MESSAGE - 3)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return { ...error, message: `${kept}...` };
};

const errorLine = (error: ProtocolError): string =>
  `${JSON.stringify({ error: withValidMessage(error), ok: false })}\n`;

const writeError = (
  error: ProtocolError,
  json: boolean,
  io: NodeCliIo,
): void => {
  if (json) {
    io.stderr(errorLine(error));
    return;
  }
  io.stderr(`maia-node: ${error.message}\nRun 'maia-node --help' for usage.\n`);
};

const argumentError = (message: string): ProtocolError => ({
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

const validateArguments = (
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

const isProtocolError = (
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

const parseArguments = (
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

type ErrorReport = {
  readonly error: ProtocolError;
  readonly exitCode?: number;
  readonly io: NodeCliIo;
  readonly json: boolean;
};

const reportError = (report: ErrorReport): number => {
  writeError(report.error, report.json, report.io);
  return report.exitCode ?? EXIT_USAGE;
};

const desktopRuntimeOptions = (
  parsed: DesktopArguments,
  options: RunNodeCliOptions,
): RunDesktopNodeOptions => ({
  ...(parsed.bootstrapChannel === true ? { bootstrapChannel: true } : {}),
  ...(options.commit === undefined ? {} : { commit: options.commit }),
  io: options.io,
  ...(options.nativeProcessHostIdentity === undefined
    ? {}
    : { nativeProcessHostIdentity: options.nativeProcessHostIdentity }),
  ...(options.nodeExecutablePath === undefined
    ? {}
    : { nodeExecutablePath: options.nodeExecutablePath }),
  ...((parsed.profile ?? options.profile) === undefined
    ? {}
    : { profile: parsed.profile ?? options.profile }),
  version: options.version,
  ...(options.runtimeRootOverride === undefined
    ? {}
    : { runtimeRootOverride: options.runtimeRootOverride }),
});

/**
 * Opens the file `--error-file` names before the start, new and readable by
 * its owner alone, so a failure much later writes to the file its caller
 * made the folder for, even once that caller removed it. None without the
 * option or when the file cannot exist: the start goes on and reports on
 * stderr.
 */
const openErrorFile = (path: string | undefined) =>
  path === undefined
    ? Effect.succeedNone
    : Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        return yield* fileSystem.open(path, {
          flag: "wx",
          mode: 0o600,
          noFollow: true,
        });
      }).pipe(Effect.option);

const writeErrorFile = (
  file: Option.Option<FileSystem.File>,
  error: ProtocolError,
) =>
  Option.match(file, {
    onNone: () => Effect.void,
    onSome: (open) =>
      open
        .writeAll(new TextEncoder().encode(errorLine(error)))
        .pipe(Effect.ignore),
  });

const runDesktop = (parsed: DesktopArguments, options: RunNodeCliOptions) => {
  const dependencies = options.dependencies ?? { startDesktop: runDesktopNode };
  return Effect.gen(function* () {
    const errorFile = yield* openErrorFile(parsed.errorFile);
    return yield* dependencies
      .startDesktop(desktopRuntimeOptions(parsed, options))
      .pipe(
        Effect.as(0),
        Effect.catch((error) => {
          const failure = toProtocolError(error);
          return writeErrorFile(errorFile, failure).pipe(
            Effect.andThen(
              Effect.sync(() =>
                reportError({
                  error: failure,
                  exitCode: error.retryable
                    ? EXIT_TEMPORARY_FAILURE
                    : EXIT_SOFTWARE,
                  io: options.io,
                  json: parsed.json,
                }),
              ),
            ),
          );
        }),
      );
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));
};

const runStateCheck = (
  parsed: StateCheckArguments,
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  checkState({
    profile: parsed.profile ?? options.profile ?? DEFAULT_PROFILE,
    ...(options.runtimeRootOverride === undefined
      ? {}
      : { runtimeRootOverride: options.runtimeRootOverride }),
    version: options.version,
  }).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.map((result) => {
      writeSuccess(result, parsed.json, options.io);
      return 0;
    }),
    Effect.catch((error) =>
      Effect.sync(() =>
        reportError({
          error: toProtocolError(error),
          exitCode: EXIT_SOFTWARE,
          io: options.io,
          json: parsed.json,
        }),
      ),
    ),
  );

/** Where a release command works: the overrides this run carries, if any. */
const releaseLocation = (options: RunNodeCliOptions) => ({
  ...(options.releaseHome === undefined ? {} : { home: options.releaseHome }),
  ...(options.releasePlatform === undefined
    ? {}
    : { platform: options.releasePlatform }),
  ...(options.runtimeRootOverride === undefined
    ? {}
    : { runtimeRootOverride: options.runtimeRootOverride }),
});

/** A string is a usage error from the piped confirmation; anything else a release failure. */
const reportReleaseFailure = (
  error: NodeRuntimeError | string,
  parsed: ReleaseCommandLine,
  options: RunNodeCliOptions,
): number =>
  typeof error === "string"
    ? reportError({
        error: argumentError(error),
        io: options.io,
        json: parsed.json,
      })
    : reportError({
        error: toProtocolError(error),
        exitCode: error.retryable ? EXIT_TEMPORARY_FAILURE : EXIT_SOFTWARE,
        io: options.io,
        json: parsed.json,
      });

const runParsedRelease = (
  parsed: ReleaseCommandLine,
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  readPipedConfirmation(parsed).pipe(
    Effect.flatMap((confirmed) =>
      runReleaseCommand(confirmed, releaseLocation(options)),
    ),
    Effect.provide(options.releaseServices ?? releaseServicesLayer),
    Effect.map((result) => {
      writeSuccess(result, parsed.json, options.io);
      return 0;
    }),
    Effect.catch((error) =>
      Effect.sync(() => reportReleaseFailure(error, parsed, options)),
    ),
  );

const runRelease = (
  arguments_: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  const parsed = parseReleaseCommandLine(arguments_);
  if (typeof parsed !== "string") return runParsedRelease(parsed, options);
  const json = arguments_.includes("--json");
  return Effect.sync(() =>
    reportError({ error: argumentError(parsed), io: options.io, json }),
  );
};

const runParsedCommand = (
  parsed: ParsedArguments,
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  if (parsed.command === "desktop") return runDesktop(parsed, options);
  if (parsed.command === "state-check") return runStateCheck(parsed, options);
  return Effect.sync(() => {
    const result =
      parsed.command === "help"
        ? createHelpResult(options.version)
        : createVersionResult(options.version, options.commit);
    writeSuccess(result, parsed.json, options.io);
    return 0;
  });
};

const runRemote = (
  arguments_: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  const parsed = parseRemoteCommandLine(arguments_);
  if (typeof parsed === "string") {
    return Effect.sync(() =>
      reportError({
        error: argumentError(parsed),
        io: options.io,
        json: arguments_.includes("--json"),
      }),
    );
  }
  return runRemoteCommandLine(parsed, {
    io: options.io,
    release: installedReleaseManifest({
      ...(options.releaseHome === undefined
        ? {}
        : { home: options.releaseHome }),
      version: options.version,
    }),
    ...(options.runtimeRootOverride === undefined
      ? {}
      : { runtimeRootOverride: options.runtimeRootOverride }),
    version: options.version,
  }).pipe(Effect.provide(options.remotePlatform ?? remotePlatformLayer));
};

const runService = (
  arguments_: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  runServiceCommandLine(arguments_, {
    ...(options.releaseHome === undefined ? {} : { home: options.releaseHome }),
    ...(options.serviceHost === undefined ? {} : { host: options.serviceHost }),
    io: options.io,
    ...(options.serviceServices === undefined
      ? {}
      : { services: options.serviceServices }),
    version: options.version,
  });

/** The group whose help a bounded command line asks for, if any. */
const helpGroupOf = (arguments_: readonly string[]): string | undefined =>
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

const runGroupHelp = (
  group: string,
  json: boolean,
  options: RunNodeCliOptions,
): Effect.Effect<number> =>
  Effect.sync(() => {
    writeSuccess(
      createGroupHelpResult(options.version, group),
      json,
      options.io,
    );
    return 0;
  });

export const runNodeCli = (
  given: readonly string[],
  options: RunNodeCliOptions,
): Effect.Effect<number> => {
  const arguments_ = jsonAfterGroup(given);
  const helpGroup = helpGroupOf(arguments_);
  if (helpGroup !== undefined)
    return runGroupHelp(helpGroup, arguments_.includes("--json"), options);
  if (arguments_[0] === "bridge" || arguments_[0] === "remote") {
    return runRemote(arguments_, options);
  }
  const usageError = (error: ProtocolError): Effect.Effect<number> =>
    Effect.sync(() =>
      reportError({
        error,
        io: options.io,
        json: arguments_.includes("--json"),
      }),
    );
  const validationError = validateArguments(arguments_);
  if (validationError !== undefined) return usageError(validationError);
  if (arguments_[0] === "release") return runRelease(arguments_, options);
  if (arguments_[0] === "service") return runService(arguments_, options);
  const parsed = parseArguments(arguments_);
  return isProtocolError(parsed)
    ? usageError(parsed)
    : runParsedCommand(parsed, options);
};
