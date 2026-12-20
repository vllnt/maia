import { REMOTE_USAGE } from "../../remote/index.js";
import { RELEASE_USAGE } from "../release-command/index.js";
import { SERVICE_USAGE } from "../service-command/index.js";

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

export const createHelpResult = (version: string): NodeHelpResult => ({
  command: "help",
  commands: HELP_COMMANDS,
  name: "maia-node",
  usage: HELP_USAGE,
  version,
});

/** The words that take commands of their own: `maia-node <group> <command> ...`. */
export const COMMAND_GROUPS = new Set([
  "bridge",
  "release",
  "remote",
  "service",
  "state",
]);
const HELP_FLAGS = new Set(["--help", "-h"]);

/** The help of one command group: its own lines of the full help. */
export const createGroupHelpResult = (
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
export const jsonAfterGroup = (
  arguments_: readonly string[],
): readonly string[] =>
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
export const groupAskingHelp = (
  arguments_: readonly string[],
): string | undefined => {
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

export const createVersionResult = (
  version: string,
  commit: string | undefined,
): NodeVersionResult => ({
  command: "version",
  ...(commit === undefined ? {} : { commit }),
  name: "maia-node",
  version,
});

export const formatHumanHelp = (result: NodeHelpResult): string => {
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
