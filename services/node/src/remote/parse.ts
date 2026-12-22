import { Duration } from "effect";

import {
  DEFAULT_INSTALL_PROFILE as DEFAULT_PROFILE,
  DEFAULT_KEEP_RELEASES,
  MAX_KEEP_RELEASES,
  MIN_KEEP_RELEASES,
  PROFILE_PATTERN,
} from "./host/index.js";
import {
  type Options,
  parseTarget,
  readOptions,
  text,
  unexpectedOption,
} from "./options.js";
import type { RemoteTarget } from "./output.js";
import {
  INSTALL_CONTRACT,
  MAX_IDLE_WAIT_MINUTES,
  type UpdateDrain,
} from "./update/index.js";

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
