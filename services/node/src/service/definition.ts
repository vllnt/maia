import { join } from "node:path";

import { isPlainAbsolutePath } from "@maiaos/sdk/node/effect";

import type { ReleaseLayout } from "../release/index.js";
import {
  NODE_ENVIRONMENT,
  PROFILE_PATTERN,
  type ServiceDefinition,
} from "../remote/host/index.js";

export const SERVICE_SCHEMA = "maia.user-service/v1";

/** The comment of every definition Maia writes; `remove` deletes no file without it. */
export const MANAGED_COMMENT = `<!-- Managed by Maia (${SERVICE_SCHEMA}) -->`;

/**
 * The variable the Node reads its runtime folder from. A service gets a
 * minimal environment, and a Node without this variable would publish its
 * connection descriptor where no client of this user looks.
 */
export const TEMPORARY_DIRECTORY_VARIABLE = "TMPDIR";

/**
 * The variable that names the Maia home. The service pins its own home, so
 * the Node reads that home's settings and sign-ins: a Node of another home
 * (the Nightly app's, beside Stable's `~/.maia`) never reads `~/.maia`.
 */
export const HOME_VARIABLE = "MAIA_HOME";

/**
 * The service of one profile on a person's machine: the entry part of the
 * model the Linux unit renders from, and where the service's output goes.
 */
export type UserService = Pick<
  ServiceDefinition,
  | "entryPath"
  | "environment"
  | "execStart"
  | "unitName"
  | "unitPath"
  | "workingDirectory"
> & { readonly logPath: string };

/** Runs the entry point without the Node.js variables a session could inject. */
const ENVIRONMENT_PROGRAM = "/usr/bin/env";

/** Where the system keeps its own programs, `git` among them; last on the service's PATH. */
const SYSTEM_DIRECTORIES = [
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
] as const;

/**
 * The service manager's name for a profile's service. It shares the prefix of
 * the Desktop app's bundle identifier (`dev.maia.desktop`), so the app and
 * its Node sit in one namespace.
 */
export const labelFor = (profile: string): string => `dev.maia.node.${profile}`;

/** The home's bin, the pinned directories, then the system's, each listed once. */
const pathOf = (layout: ReleaseLayout, pinned: readonly string[]): string =>
  [...new Set([layout.binDirectory, ...pinned, ...SYSTEM_DIRECTORIES])].join(
    ":",
  );

/** What a definition pins, because a service gets none of the shell's environment. */
export type ServicePins = {
  /** The directories of the vendor CLIs, in the order the Node resolves them, then the interpreter's. */
  readonly pathDirectories: readonly string[];
  /** The user's own temporary directory, as the system names it. */
  readonly temporaryDirectory: string;
};

/**
 * The service that runs the launcher of one Maia home for one profile, as a
 * person starts it by hand with `maia-node --profile <profile>`. The
 * launcher reads the selected version at each start, so the definition names
 * no release and a switch rewrites nothing here. It spells the start
 * `--desktop`, the form every release accepts: `release use` may select a
 * version from before the bare start. Its environment is the three
 * pinned values: a PATH on which the Node resolves each vendor CLI found at
 * install, the temporary directory, so the Node publishes its connection
 * descriptor where a hand-started Node of this user and profile does, and
 * the Maia home whose launcher it runs. A
 * service without pins has no environment and does not render; `show` and
 * `remove` need its paths alone.
 */
export const userService = (input: {
  readonly layout: ReleaseLayout;
  readonly pins?: ServicePins;
  readonly profile: string;
  readonly userHome: string;
}): UserService => {
  const unitName = labelFor(input.profile);
  const entryPath = join(input.layout.binDirectory, "maia-node");
  return {
    entryPath,
    environment:
      input.pins === undefined
        ? []
        : [
            ["PATH", pathOf(input.layout, input.pins.pathDirectories)],
            [TEMPORARY_DIRECTORY_VARIABLE, input.pins.temporaryDirectory],
            [HOME_VARIABLE, input.layout.root],
          ],
    execStart: [entryPath, "--desktop", "--profile", input.profile],
    logPath: join(
      input.userHome,
      "Library/Logs/Maia",
      `node-${input.profile}.log`,
    ),
    unitName,
    unitPath: join(input.userHome, "Library/LaunchAgents", `${unitName}.plist`),
    workingDirectory: input.layout.root,
  };
};

/** The environment a definition holds: a PATH of plain directories, then a plain temporary directory and a plain Maia home. */
const isPinned = (environment: UserService["environment"]): boolean => {
  const path = environment[0]?.[1] ?? "";
  return (
    environment.map(([name]) => name).join(":") ===
      `PATH:${TEMPORARY_DIRECTORY_VARIABLE}:${HOME_VARIABLE}` &&
    path.split(":").every((directory) => isPlainAbsolutePath(directory)) &&
    isPlainAbsolutePath(environment[1]?.[1] ?? "") &&
    isPlainAbsolutePath(environment[2]?.[1] ?? "")
  );
};

/**
 * The definition holds values without escaping, so every path must be plain
 * and the profile a profile name, and it holds the three pinned values and no
 * other. Rendering refuses anything else.
 */
export const isRenderable = (service: UserService): boolean =>
  [
    service.entryPath,
    service.logPath,
    service.unitPath,
    service.workingDirectory,
  ].every((path) => isPlainAbsolutePath(path)) &&
  isPinned(service.environment) &&
  PROFILE_PATTERN.test(service.execStart.at(-1) ?? "");

/** The paths a definition would hold that are not plain, to name in a refusal. */
export const unsafePathsOf = (service: UserService): readonly string[] =>
  [
    service.entryPath,
    service.logPath,
    service.unitPath,
    service.workingDirectory,
    ...service.environment.flatMap(([, value]) => value.split(":")),
  ].filter((path) => !isPlainAbsolutePath(path));

/** The PATH a definition Maia wrote pins, read back from its text. */
export const pinnedPathOf = (definition: string): string | undefined =>
  /<key>PATH<\/key>\n {4}<string>([^<]*)<\/string>/u.exec(definition)?.[1];

const entry = (key: string, value: string, indent = "  "): string[] => [
  `${indent}<key>${key}</key>`,
  `${indent}${value}`,
];

const text = (value: string): string => `<string>${value}</string>`;

const dictionary = (entries: readonly string[]): string =>
  ["<dict>", ...entries, "  </dict>"].join("\n");

const HEADER = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  MANAGED_COMMENT,
  '<plist version="1.0">',
  "<dict>",
] as const;

const NO_CORE_FILE = dictionary(entry("Core", "<integer>0</integer>", "    "));

/** How long the manager gives the Node to stop before it kills it (`ExitTimeOut`). */
export const EXIT_TIMEOUT_SECONDS = 30;

/**
 * The run policy, as the Linux unit states it: start at login, start again
 * after a failed exit and never after a clean stop, at least 5 seconds
 * between two starts, 30 seconds to stop, a private file mode, no core file.
 */
const POLICY = [
  ...entry("RunAtLoad", "<true/>"),
  ...entry(
    "KeepAlive",
    dictionary(entry("SuccessfulExit", "<false/>", "    ")),
  ),
  ...entry("ThrottleInterval", "<integer>5</integer>"),
  ...entry("ExitTimeOut", `<integer>${String(EXIT_TIMEOUT_SECONDS)}</integer>`),
  ...entry("Umask", "<integer>63</integer>"),
  ...entry("SoftResourceLimits", NO_CORE_FILE),
  ...entry("HardResourceLimits", NO_CORE_FILE),
] as const;

/** The entry point, run without the Node.js variables a session could inject. */
const programOf = (service: UserService): string[] =>
  entry(
    "ProgramArguments",
    [
      "<array>",
      ...[
        ENVIRONMENT_PROGRAM,
        ...NODE_ENVIRONMENT.flatMap((name) => ["-u", name]),
        ...service.execStart,
      ].map((word) => `    ${text(word)}`),
      "  </array>",
    ].join("\n"),
  );

/**
 * The per-user agent definition of one service. It names no address and no
 * port: the Node binds what it binds without it.
 */
export const renderDefinition = (service: UserService): string => {
  if (!isRenderable(service)) {
    throw new TypeError("The service definition holds an unsafe value.");
  }
  return [
    ...HEADER,
    ...entry("Label", text(service.unitName)),
    ...programOf(service),
    ...entry(
      "EnvironmentVariables",
      dictionary(
        service.environment.flatMap(([name, value]) =>
          entry(name, text(value), "    "),
        ),
      ),
    ),
    ...entry("WorkingDirectory", text(service.workingDirectory)),
    ...POLICY,
    ...entry("StandardOutPath", text(service.logPath)),
    ...entry("StandardErrorPath", text(service.logPath)),
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
};

/** The service manager's name for the updater of a profile, beside its Node's. */
export const updaterLabelFor = (profile: string): string =>
  `dev.maia.update.${profile}`;

/** How often the updater ticks without a request, as the Linux timer does. */
export const UPDATER_INTERVAL_SECONDS = 900;

/**
 * The agent that runs the updater of one profile (`maia-node remote update`)
 * every 15 minutes and whenever a request rings its doorbell, the macOS form
 * of `maia-update.timer` and `maia-update.path`. It reads the updater config
 * from the Maia home and runs with the environment of the profile's Node.
 */
export type UpdaterAgent = {
  readonly configPath: string;
  readonly doorbellPath: string;
  readonly execStart: readonly string[];
  readonly label: string;
  readonly logPath: string;
  readonly profile: string;
  readonly service: UserService;
  readonly unitPath: string;
};

/** The name the updater config gives this machine's own Node: `maia node update apply local`. */
export const LOCAL_NODE_NAME = "local";

/**
 * The updater config an install with `--updater` writes when the Maia home
 * has none: this machine's Node of the profile, in the home the agent runs,
 * on the canary channel with every other value at its default.
 */
export const renderUpdaterConfig = (agent: UpdaterAgent): string =>
  `${JSON.stringify(
    {
      nodes: [
        {
          local: true,
          name: LOCAL_NODE_NAME,
          profile: agent.profile,
          root: agent.service.workingDirectory,
        },
      ],
    },
    undefined,
    2,
  )}\n`;

/** The updater agent of the profile whose Node `service` runs. */
export const updaterAgent = (
  service: UserService,
  input: {
    readonly doorbellPath: string;
    readonly profile: string;
    readonly userHome: string;
  },
): UpdaterAgent => {
  const { doorbellPath, profile, userHome } = input;
  const label = updaterLabelFor(profile);
  const configPath = join(service.workingDirectory, "updater.json");
  const update = ["update", "--config", configPath, "--profile", profile];
  return {
    configPath,
    doorbellPath,
    execStart: [service.entryPath, "remote", ...update],
    label,
    logPath: join(userHome, "Library/Logs/Maia", `update-${profile}.log`),
    profile,
    service,
    unitPath: join(userHome, "Library/LaunchAgents", `${label}.plist`),
  };
};

/** The paths an updater agent holds besides its Node's must be plain too. */
const isAgentRenderable = (agent: UpdaterAgent): boolean =>
  isRenderable(agent.service) &&
  [agent.configPath, agent.doorbellPath, agent.logPath, agent.unitPath].every(
    (path) => isPlainAbsolutePath(path),
  );

/** One tick at a time, at low priority, never kept alive: launchd starts no second run while one runs. */
const UPDATER_POLICY = [
  ...entry(
    "StartInterval",
    `<integer>${String(UPDATER_INTERVAL_SECONDS)}</integer>`,
  ),
  ...entry("Nice", "<integer>10</integer>"),
  ...entry("ProcessType", text("Background")),
  ...entry("Umask", "<integer>63</integer>"),
] as const;

/** The per-user agent definition of a profile's updater. */
export const renderUpdaterDefinition = (agent: UpdaterAgent): string => {
  if (!isAgentRenderable(agent)) {
    throw new TypeError("The updater definition holds an unsafe value.");
  }
  return [
    ...HEADER,
    ...entry("Label", text(agent.label)),
    ...programOf({ ...agent.service, execStart: agent.execStart }),
    ...entry(
      "EnvironmentVariables",
      dictionary(
        agent.service.environment.flatMap(([name, value]) =>
          entry(name, text(value), "    "),
        ),
      ),
    ),
    ...entry("WorkingDirectory", text(agent.service.workingDirectory)),
    ...entry(
      "WatchPaths",
      ["<array>", `    ${text(agent.doorbellPath)}`, "  </array>"].join("\n"),
    ),
    ...UPDATER_POLICY,
    ...entry("StandardOutPath", text(agent.logPath)),
    ...entry("StandardErrorPath", text(agent.logPath)),
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
};
