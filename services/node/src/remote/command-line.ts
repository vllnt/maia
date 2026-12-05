import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import {
  Duration,
  Effect,
  type FileSystem,
  Layer,
  Logger,
  type Stdio,
} from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { serveBridge } from "./bridge/index.js";
import { LOCAL_HOST, remoteCommandFor } from "./command/index.js";
import {
  DEFAULT_INSTALL_PROFILE as DEFAULT_PROFILE,
  DEFAULT_INSTALL_ROOT as DEFAULT_ROOT,
  DEFAULT_KEEP_RELEASES,
  jsonLine,
  MAX_KEEP_RELEASES,
  MIN_KEEP_RELEASES,
  parseRootSpec,
  PROFILE_PATTERN,
  SSH_HOST_PATTERN,
} from "./host/index.js";
import type { ReleaseDefault } from "./install/index.js";
import {
  installReply,
  probeReply,
  type RemoteCliIo,
  type RemoteTarget,
  rollbackReply,
  switchReply,
  uninstallReply,
  updateReply,
  writeFailure,
  writeReply,
} from "./output.js";
import {
  INSTALL_CONTRACT,
  MAX_IDLE_WAIT_MINUTES,
  type UpdateDrain,
} from "./update/index.js";

const EXIT_SOFTWARE = 70;
/** Room for the longest call an updater makes: `remote install` in the install contract (18 arguments). */
const MAX_ARGUMENTS = 20;
const MAX_ARGUMENT_LENGTH = 1024;

export type RemoteCommandLine =
  | (RemoteTarget & {
      readonly command: "install";
      /** Set when an updater hands the install over in the install contract; the updater alone sends these flags. */
      readonly contract?: UpdateDrain;
      readonly keep: number;
      /** The release manifest; absent, the installed release of the version this program runs. */
      readonly release?: string;
      readonly runtime: string;
    })
  | (RemoteTarget & {
      readonly command: "probe";
      readonly release?: string;
      readonly runtime?: string;
    })
  | (RemoteTarget & { readonly command: "rollback" })
  | (RemoteTarget & { readonly command: "uninstall"; readonly purge: boolean })
  | { readonly command: "bridge"; readonly profile: string }
  | {
      readonly command: "pause";
      readonly json: boolean;
      /** The profile whose updates pause; absent, every profile on this machine. */
      readonly profile?: string;
      readonly reason: string;
    }
  | {
      readonly command: "resume";
      readonly json: boolean;
      /** The profile whose pause lifts; absent, the machine-wide pause. */
      readonly profile?: string;
    }
  | {
      readonly command: "update";
      readonly config: string;
      readonly json: boolean;
      /** The profile whose updater files the tick uses; absent, the config's local Node's, else `default`. */
      readonly profile?: string;
      readonly repaired?: string;
    };

export const REMOTE_USAGE = [
  "maia-node bridge [--profile <name>]",
  "maia-node remote probe (<ssh-host> | --local) [--root <dir>] [--profile <name>] [--release <maia-node.release.json> --node-runtime <node>] [--json]",
  "maia-node remote install (<ssh-host> | --local) --node-runtime <node> [--release <maia-node.release.json>] [--root <dir>] [--profile <name>] [--keep <n>] [--json]",
  "maia-node remote pause [--profile <name>] [--reason <text>] [--json]",
  "maia-node remote resume [--profile <name>] [--json]",
  "maia-node remote update --config <updater.json> [--profile <name>] [--repaired <node-name>] [--json]",
  "maia-node remote rollback (<ssh-host> | --local) [--root <dir>] [--profile <name>] [--json]",
  "maia-node remote uninstall (<ssh-host> | --local) [--root <dir>] [--profile <name>] [--purge] [--json]",
] as const;

type Options = ReadonlyMap<string, string | true>;
type ReadOptions = {
  readonly options: Options;
  readonly positional: readonly string[];
};

const VALUE_OPTIONS = new Set([
  "--config",
  "--contract",
  "--idle-wait",
  "--keep",
  "--node-runtime",
  "--profile",
  "--reason",
  "--release",
  "--repaired",
  "--root",
]);
const FLAG_OPTIONS = new Set([
  "--json",
  "--local",
  "--purge",
  "--restart-busy",
]);

const EMPTY_READ: ReadOptions = { options: new Map(), positional: [] };

const withOption = (
  read: ReadOptions,
  name: string,
  value: string | true,
): ReadOptions => ({
  ...read,
  options: new Map([...read.options, [name, value]]),
});

const readOption = (
  tokens: readonly string[],
  read: ReadOptions,
): ReadOptions | string => {
  const [token = "", value, ...rest] = tokens;
  if (read.options.has(token)) return `Option '${token}' may be used once.`;
  if (FLAG_OPTIONS.has(token)) {
    return readOptions(tokens.slice(1), withOption(read, token, true));
  }
  if (!VALUE_OPTIONS.has(token)) {
    return `Unknown option '${token.slice(0, 64)}'.`;
  }
  return value === undefined || value.startsWith("--")
    ? `Option '${token}' requires a value.`
    : readOptions(rest, withOption(read, token, value));
};

const readOptions = (
  tokens: readonly string[],
  read: ReadOptions = EMPTY_READ,
): ReadOptions | string => {
  const [token] = tokens;
  if (token === undefined) return read;
  return token.startsWith("--")
    ? readOption(tokens, read)
    : readOptions(tokens.slice(1), {
        ...read,
        positional: [...read.positional, token],
      });
};

const text = (options: Options, name: string): string | undefined => {
  const value = options.get(name);
  return typeof value === "string" ? value : undefined;
};

const unexpectedOption = (
  options: Options,
  names: readonly string[],
): string | undefined =>
  [...options.keys()].find((name) => !names.includes(name));

const SSH_HOST_MESSAGE =
  "Name one SSH host (letters, digits, '.', '_', '@' and '-'), or give --local for this machine.";

/** The host a command names: this machine with `--local`, else the one SSH host. */
const hostOf = (read: ReadOptions): string | undefined => {
  const [host, ...rest] = read.positional;
  if (read.options.has("--local")) {
    return host === undefined ? LOCAL_HOST : undefined;
  }
  return host !== undefined && rest.length === 0 && SSH_HOST_PATTERN.test(host)
    ? host
    : undefined;
};

const parseTarget = (read: ReadOptions): RemoteTarget | string => {
  const host = hostOf(read);
  if (host === undefined) return SSH_HOST_MESSAGE;
  const profile = text(read.options, "--profile") ?? DEFAULT_PROFILE;
  if (!PROFILE_PATTERN.test(profile)) return "The profile name is invalid.";
  const rootText = text(read.options, "--root") ?? DEFAULT_ROOT;
  const root = parseRootSpec(rootText);
  return root === undefined
    ? "The root must be '~/<dir>' or an absolute path of plain names."
    : { host, json: read.options.has("--json"), profile, root, rootText };
};

const COMMAND_OPTIONS = {
  install: [
    "--contract",
    "--idle-wait",
    "--json",
    "--keep",
    "--local",
    "--node-runtime",
    "--profile",
    "--release",
    "--restart-busy",
    "--root",
  ],
  probe: [
    "--json",
    "--local",
    "--node-runtime",
    "--profile",
    "--release",
    "--root",
  ],
  rollback: ["--json", "--local", "--profile", "--root"],
  uninstall: ["--json", "--local", "--profile", "--purge", "--root"],
} as const;

type Subcommand = keyof typeof COMMAND_OPTIONS;

const isSubcommand = (value: string | undefined): value is Subcommand =>
  value === "install" ||
  value === "probe" ||
  value === "rollback" ||
  value === "uninstall";

const parseKeep = (options: Options): number | string => {
  const raw = text(options, "--keep") ?? String(DEFAULT_KEEP_RELEASES);
  const keep = /^\d{1,2}$/u.test(raw) ? Number(raw) : Number.NaN;
  return keep >= MIN_KEEP_RELEASES && keep <= MAX_KEEP_RELEASES
    ? keep
    : `--keep must be ${String(MIN_KEEP_RELEASES)}-${String(MAX_KEEP_RELEASES)}.`;
};

/**
 * The drain an updater asks for in the install contract; undefined for an
 * install by hand. The updater alone sends `--contract`, `--idle-wait` and
 * `--restart-busy` (`contractArguments`), so the usage leaves them out. This
 * release answers contract 1 alone, so an updater that asks for another fails
 * here, before the install reads the host.
 */
const parseContract = (options: Options): string | undefined | UpdateDrain => {
  const contract = text(options, "--contract");
  if (contract === undefined) {
    return options.has("--idle-wait") || options.has("--restart-busy")
      ? "--idle-wait and --restart-busy need --contract."
      : undefined;
  }
  if (contract !== String(INSTALL_CONTRACT)) {
    return `This release answers install contract ${String(INSTALL_CONTRACT)} only.`;
  }
  const raw = text(options, "--idle-wait") ?? "0";
  const minutes = /^\d{1,2}$/u.test(raw) ? Number(raw) : Number.NaN;
  return minutes <= MAX_IDLE_WAIT_MINUTES
    ? {
        idleWait: Duration.minutes(minutes),
        restartBusy: options.has("--restart-busy"),
      }
    : `--idle-wait must be 0-${String(MAX_IDLE_WAIT_MINUTES)} minutes.`;
};

const parseInstall = (
  target: RemoteTarget,
  options: Options,
): RemoteCommandLine | string => {
  const keep = parseKeep(options);
  const contract = parseContract(options);
  const release = text(options, "--release");
  const runtime = text(options, "--node-runtime");
  if (typeof keep === "string") return keep;
  if (typeof contract === "string") return contract;
  return runtime === undefined
    ? "remote install needs --node-runtime."
    : {
        ...target,
        command: "install",
        ...(contract === undefined ? {} : { contract }),
        keep,
        ...(release === undefined ? {} : { release }),
        runtime,
      };
};

const parseProbe = (
  target: RemoteTarget,
  options: Options,
): RemoteCommandLine | string => {
  const release = text(options, "--release");
  const runtime = text(options, "--node-runtime");
  if (release === undefined || runtime === undefined) {
    return release === runtime
      ? { ...target, command: "probe" }
      : "Give --release and --node-runtime together.";
  }
  return { ...target, command: "probe", release, runtime };
};

const parseSubcommand = (
  subcommand: Subcommand,
  target: RemoteTarget,
  options: Options,
): RemoteCommandLine | string => {
  if (subcommand === "install") return parseInstall(target, options);
  if (subcommand === "probe") return parseProbe(target, options);
  return subcommand === "rollback"
    ? { ...target, command: "rollback" }
    : { ...target, command: "uninstall", purge: options.has("--purge") };
};

const parseSwitch = (
  subcommand: "pause" | "resume",
  tokens: readonly string[],
): RemoteCommandLine | string => {
  const read = readOptions(tokens);
  if (typeof read === "string") return read;
  const allowed =
    subcommand === "pause"
      ? ["--json", "--profile", "--reason"]
      : ["--json", "--profile"];
  const unexpected = unexpectedOption(read.options, allowed);
  if (unexpected !== undefined || read.positional.length > 0) {
    return `remote ${subcommand} takes ${allowed.join(", ")} only.`;
  }
  const profile = text(read.options, "--profile");
  if (profile !== undefined && !PROFILE_PATTERN.test(profile)) {
    return "The profile name is invalid.";
  }
  const scope = {
    json: read.options.has("--json"),
    ...(profile === undefined ? {} : { profile }),
  };
  return subcommand === "pause"
    ? {
        command: "pause",
        ...scope,
        reason: text(read.options, "--reason") ?? "",
      }
    : { command: "resume", ...scope };
};

const parseUpdate = (tokens: readonly string[]): RemoteCommandLine | string => {
  const read = readOptions(tokens);
  if (typeof read === "string") return read;
  const config = text(read.options, "--config");
  const profile = text(read.options, "--profile");
  const repaired = text(read.options, "--repaired");
  if (profile !== undefined && !PROFILE_PATTERN.test(profile)) {
    return "The profile name is invalid.";
  }
  return config === undefined ||
    read.positional.length > 0 ||
    unexpectedOption(read.options, [
      "--config",
      "--json",
      "--profile",
      "--repaired",
    ]) !== undefined
    ? "remote update takes --config <file>, --profile <name>, --repaired <node-name> and --json only."
    : {
        command: "update",
        config,
        json: read.options.has("--json"),
        ...(profile === undefined ? {} : { profile }),
        ...(repaired === undefined ? {} : { repaired }),
      };
};

const parseRemote = (
  subcommand: string | undefined,
  tokens: readonly string[],
): RemoteCommandLine | string => {
  if (subcommand === "update") return parseUpdate(tokens);
  if (subcommand === "pause" || subcommand === "resume") {
    return parseSwitch(subcommand, tokens);
  }
  if (!isSubcommand(subcommand)) {
    return "Use remote probe, install, pause, resume, rollback, uninstall or update.";
  }
  const read = readOptions(tokens);
  if (typeof read === "string") return read;
  const unexpected = unexpectedOption(
    read.options,
    COMMAND_OPTIONS[subcommand],
  );
  if (unexpected !== undefined) {
    return `Option '${unexpected}' does not apply to remote ${subcommand}.`;
  }
  const target = parseTarget(read);
  return typeof target === "string"
    ? target
    : parseSubcommand(subcommand, target, read.options);
};

const parseBridge = (tokens: readonly string[]): RemoteCommandLine | string => {
  const read = readOptions(tokens);
  if (typeof read === "string") return read;
  const profile = text(read.options, "--profile") ?? DEFAULT_PROFILE;
  return read.positional.length === 0 &&
    unexpectedOption(read.options, ["--profile"]) === undefined &&
    PROFILE_PATTERN.test(profile)
    ? { command: "bridge", profile }
    : "Usage: maia-node bridge [--profile <name>]";
};

/** Parses `maia-node bridge ...` and `maia-node remote ...`; a string is a usage error. */
export const parseRemoteCommandLine = (
  arguments_: readonly string[],
): RemoteCommandLine | string => {
  if (
    arguments_.length > MAX_ARGUMENTS ||
    arguments_.some((argument) => argument.length > MAX_ARGUMENT_LENGTH)
  ) {
    return "Too many or too long arguments.";
  }
  const [command, subcommand, ...rest] = arguments_;
  return command === "bridge"
    ? parseBridge(arguments_.slice(1))
    : parseRemote(subcommand, rest);
};

export type RemotePlatform =
  ChildProcessSpawner | FileSystem.FileSystem | Stdio.Stdio;

export const remotePlatformLayer: Layer.Layer<RemotePlatform> = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeStdio.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

type TargetCommand = Exclude<
  RemoteCommandLine,
  { command: "bridge" | "pause" | "resume" | "update" }
>;

/** Where one command writes, and what names the release of an install that names none. */
type RemoteRun = {
  readonly io: RemoteCliIo;
  readonly release: ReleaseDefault;
};

const replyFor = (command: TargetCommand, fallback: ReleaseDefault) => {
  switch (command.command) {
    case "install":
      return installReply(command, fallback);

    case "probe":
      return probeReply(command);

    case "rollback":
      return rollbackReply(command);

    case "uninstall":
      return uninstallReply(command);
  }
};

/**
 * In the install contract the first stdout line names the contract before the
 * install reads the host; the answer, success or failure, follows it as one
 * JSON line, and the step log stays on stderr.
 */
const streamsOf = (command: TargetCommand, io: RemoteCliIo) => {
  const contract =
    command.command === "install" && command.contract !== undefined;
  return {
    announce: contract
      ? Effect.sync(() => {
          io.stdout(jsonLine({ contract: INSTALL_CONTRACT }));
        })
      : Effect.void,
    failures: contract ? { ...io, stderr: io.stdout } : io,
    json: contract || command.json,
  };
};

const runTarget = (
  command: TargetCommand,
  { io, release }: RemoteRun,
): Effect.Effect<
  number,
  never,
  ChildProcessSpawner | FileSystem.FileSystem
> => {
  const { announce, failures, json } = streamsOf(command, io);
  return announce.pipe(
    Effect.andThen(replyFor(command, release)),
    Effect.provide(remoteCommandFor(command.host)),
    Effect.map((reply) => writeReply(io, json, reply)),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.sync(() => writeFailure(failures, json, error)),
    ),
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        io.stderr(
          `maia-node: The remote command failed unexpectedly: ${defect instanceof Error ? defect.message : "unknown defect"}\n`,
        );
        return EXIT_SOFTWARE;
      }),
    ),
  );
};

const runSwitch = (
  command: Extract<RemoteCommandLine, { command: "pause" | "resume" }>,
  io: RemoteCliIo,
): Effect.Effect<number, never, FileSystem.FileSystem> =>
  switchReply(command).pipe(
    Effect.map((reply) => writeReply(io, command.json, reply)),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.sync(() => writeFailure(io, command.json, error)),
    ),
  );

const runUpdateCommand = (
  command: Extract<RemoteCommandLine, { command: "update" }>,
  io: RemoteCliIo,
): Effect.Effect<number, never, ChildProcessSpawner | FileSystem.FileSystem> =>
  updateReply(command).pipe(
    Effect.map((reply) => writeReply(io, command.json, reply)),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.sync(() => writeFailure(io, command.json, error)),
    ),
  );

/**
 * Where log lines go. Text mode writes one `<UTC time> <message>` line to
 * stderr, which is the updater's journal. `--json` mode keeps stderr for the
 * failure JSON, so it replaces Effect's default logger with none.
 */
export const logsFor = (json: boolean, io: RemoteCliIo) =>
  Logger.layer(
    json
      ? []
      : [
          Logger.make(({ date, message }) => {
            io.stderr(
              `${date.toISOString()} ${[message].flat().map(String).join(" ")}\n`,
            );
          }),
        ],
  );

const runOther = (
  command: Exclude<RemoteCommandLine, { command: "bridge" }>,
  run: RemoteRun,
): Effect.Effect<
  number,
  never,
  ChildProcessSpawner | FileSystem.FileSystem
> => {
  const logs = logsFor(command.json, run.io);
  if (command.command === "pause" || command.command === "resume") {
    return runSwitch(command, run.io).pipe(Effect.provide(logs));
  }
  return (
    command.command === "update"
      ? runUpdateCommand(command, run.io)
      : runTarget(command, run)
  ).pipe(Effect.provide(logs));
};

/** Runs a parsed bridge or remote command on the Node platform layer. */
export const runRemoteCommandLine = (
  command: RemoteCommandLine,
  options: {
    readonly io: RemoteCliIo;
    /** Names the release of an install that names none. */
    readonly release: ReleaseDefault;
    readonly runtimeRootOverride?: string;
    readonly version: string;
  },
): Effect.Effect<number, never, RemotePlatform> =>
  command.command === "bridge"
    ? serveBridge({
        profile: command.profile,
        ...(options.runtimeRootOverride === undefined
          ? {}
          : { runtimeRootOverride: options.runtimeRootOverride }),
        version: options.version,
      })
    : runOther(command, options);
