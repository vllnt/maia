import { homedir, tmpdir } from "node:os";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Config, Effect, type FileSystem, Layer, Option } from "effect";

import { homeOf, layoutOf } from "../release/index.js";
import {
  LOCAL_HOST,
  type RemoteCommand,
  remoteCommandFor,
} from "../remote/command/index.js";
import {
  type NodeRuntimeError,
  toProtocolError,
} from "../runtime/errors/index.js";
import {
  installService,
  isRefusal,
  removeService,
  SERVICE_SCHEMA,
  type ServiceConfirmation,
  type ServiceError,
  type ServiceHost,
  type ServiceManager,
  serviceManagerLayer,
  type ServicePlan,
  type ServiceResult,
  type ServiceStatus,
  showService,
} from "../service/index.js";

import { INVALID_PROFILE_MESSAGE, isProfileName } from "./profile-name.js";
import { currentActor } from "./release-command.js";
import {
  type MachineServiceStart,
  startMachineService,
} from "./service-start.js";

const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const EXIT_SOFTWARE = 70;
const EXIT_UNAVAILABLE = 69;
const EXIT_USAGE = 64;
const TWO_PHASE = "[--dry-run | --confirm-digest <digest> | --yes]";

export const SERVICE_USAGE = [
  "maia-node service show [--profile <name>] [--json]",
  "maia-node service start [--profile <name>] [--json]",
  `maia-node service install [--profile <name>] [--updater] ${TWO_PHASE} [--json]`,
  `maia-node service remove [--profile <name>] ${TWO_PHASE} [--json]`,
] as const;

const USAGE = `Use one of: ${SERVICE_USAGE.map((line) => `'${line}'`).join(", ")}.`;

export type ServiceCommandLine = {
  readonly command: "install" | "remove" | "show" | "start";
  readonly confirmation: ServiceConfirmation;
  readonly json: boolean;
  readonly profile: string;
  /** `install --updater`: also write the profile's updater agent. */
  readonly updater?: true;
};

export type ServiceServices =
  FileSystem.FileSystem | RemoteCommand | ServiceManager;

export type NodeServiceResult =
  | (MachineServiceStart & {
      readonly command: "service.start";
      readonly profile: string;
      readonly schema: typeof SERVICE_SCHEMA;
      /** This `maia-node`'s version, so a caller that starts it needs no `--version` run. */
      readonly version: string;
    })
  | (ServiceResult & {
      readonly command: "service.install" | "service.remove";
      readonly schema: typeof SERVICE_SCHEMA;
    })
  | (ServiceStatus & {
      readonly command: "service.show";
      readonly schema: typeof SERVICE_SCHEMA;
    });

type Options = {
  readonly flags: readonly string[];
  readonly values: Readonly<Record<string, string>>;
};

const FLAGS = new Set(["--dry-run", "--json", "--updater", "--yes"]);
const VALUES = new Set(["--confirm-digest", "--profile"]);

const parseOptions = (
  tokens: readonly string[],
  found: Options,
): Options | string => {
  const [option, value, ...after] = tokens;
  if (option === undefined) return found;
  if (found.flags.includes(option) || option in found.values) {
    return `Option '${option}' may be used only once.`;
  }
  if (FLAGS.has(option)) {
    return parseOptions(tokens.slice(1), {
      ...found,
      flags: [...found.flags, option],
    });
  }
  if (!VALUES.has(option)) {
    return `Unknown service option '${option.replaceAll(/[\p{C}]/gu, "�")}'. ${USAGE}`;
  }
  return value === undefined
    ? `Option '${option}' requires a value.`
    : parseOptions(after, {
        ...found,
        values: { ...found.values, [option]: value },
      });
};

/** A change applies on one confirmation at most; none is a preview, and so is `--dry-run`. */
const confirmationOf = (
  { flags, values }: Options,
  command: ServiceCommandLine["command"],
): ServiceConfirmation | string => {
  const digest = values["--confirm-digest"];
  const given = [
    flags.includes("--dry-run"),
    flags.includes("--yes"),
    digest !== undefined,
  ].filter(Boolean).length;
  if (given > (command === "show" || command === "start" ? 0 : 1)) return USAGE;
  if (digest === undefined) {
    return { kind: flags.includes("--yes") ? "yes" : "none" };
  }
  return DIGEST_PATTERN.test(digest)
    ? { digest, kind: "digest" }
    : "Option '--confirm-digest' takes the 64-character digest a preview printed.";
};

const COMMANDS: ReadonlySet<string> = new Set([
  "install",
  "remove",
  "show",
  "start",
]);

const isCommand = (
  word: string | undefined,
): word is ServiceCommandLine["command"] =>
  word !== undefined && COMMANDS.has(word);

/** Reads `service show|start|install|remove` and its options, or says what is wrong. */
export const parseServiceCommandLine = (
  arguments_: readonly string[],
): ServiceCommandLine | string => {
  const [, command, ...rest] = arguments_;
  if (!isCommand(command)) return USAGE;
  const options = parseOptions(rest, { flags: [], values: {} });
  if (typeof options === "string") return options;
  const confirmation = confirmationOf(options, command);
  if (typeof confirmation === "string") return confirmation;
  const profile = options.values["--profile"] ?? "default";
  const updater = options.flags.includes("--updater");
  if (updater && command !== "install") {
    return "Option '--updater' belongs to 'service install' alone.";
  }
  return isProfileName(profile)
    ? {
        command,
        confirmation,
        json: options.flags.includes("--json"),
        profile,
        ...(updater ? { updater } : {}),
      }
    : INVALID_PROFILE_MESSAGE;
};

const runStart = (
  request: ServiceHost & { readonly profile: string },
  version: string,
) =>
  startMachineService(request).pipe(
    Effect.map((start): NodeServiceResult => ({
      ...start,
      command: "service.start",
      profile: request.profile,
      schema: SERVICE_SCHEMA,
      version,
    })),
  );

/** Runs one parsed service command on the machine `host` describes. */
export const runServiceCommand = (
  command: ServiceCommandLine,
  host: ServiceHost,
  version: string,
): Effect.Effect<NodeServiceResult, ServiceError, ServiceServices> => {
  const request = { ...host, ...command };
  if (command.command === "start") return runStart(request, version);
  if (command.command === "show") {
    return showService(request).pipe(
      Effect.map((status) => ({
        ...status,
        command: "service.show" as const,
        schema: SERVICE_SCHEMA,
      })),
    );
  }
  const [run, name] =
    command.command === "install"
      ? ([installService, "service.install"] as const)
      : ([removeService, "service.remove"] as const);
  return run(request).pipe(
    Effect.map((result) => ({
      ...result,
      command: name,
      schema: SERVICE_SCHEMA,
    })),
  );
};

const spawnerLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/** The real files and service managers: launchd's, and this machine's systemd user manager. */
export const serviceServicesLayer: Layer.Layer<ServiceServices> =
  Layer.mergeAll(
    NodeFileSystem.layer,
    serviceManagerLayer.pipe(Layer.provide(spawnerLayer)),
    remoteCommandFor(LOCAL_HOST).pipe(Layer.provide(spawnerLayer)),
  );

/** This machine: its platform, the signed-in user and the Maia home. */
const currentHost = (
  home: string | undefined,
): Effect.Effect<ServiceHost, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { uid } = yield* currentActor;
    const searchPath = yield* Config.option(Config.String("PATH")).pipe(
      Effect.orDie,
    );
    return {
      layout: layoutOf(yield* homeOf(home)),
      platform: process.platform,
      searchPath: Option.getOrElse(searchPath, () => ""),
      temporaryDirectory: tmpdir(),
      uid,
      userHome: homedir(),
    };
  });

const row = (name: string, value: string): string =>
  `  ${name.padEnd(12)}${value}\n`;

const NOT_FOUND =
  "not found; Sessions cannot use it. Install it, then run this install again";

/** What the definition pins: each vendor CLI's directory, the PATH they make and the temporary directory. */
const formatPins = (plan: ServicePlan): readonly string[] => [
  ...(plan.executors ?? []).map(({ directory, name }) =>
    row(name, directory ?? NOT_FOUND),
  ),
  ...(plan.pinnedPath === undefined ? [] : [row("PATH", plan.pinnedPath)]),
  ...(plan.temporaryDirectory === undefined
    ? []
    : [row("TMPDIR", plan.temporaryDirectory)]),
  ...(plan.shellTemporaryDirectory === undefined
    ? []
    : [
        `  This shell's TMPDIR is ${plan.shellTemporaryDirectory}: a Node started by hand from it publishes elsewhere, and the Desktop app does not find that one.\n`,
      ]),
];

const formatPlan = (plan: ServicePlan): string =>
  [
    row("profile", plan.profile),
    row("label", plan.label),
    row("definition", plan.definitionPath),
    row("executable", plan.executable),
    row("log", plan.logPath),
    ...(plan.actions.some((action) => action.endsWith("Updater"))
      ? [row("updater", plan.updaterDefinitionPath)]
      : []),
    ...formatPins(plan),
    row("actions", plan.actions.join(", ")),
    row("digest", plan.digest),
    ...(plan.replaces === undefined
      ? []
      : [
          `  Replaces the definition at ${plan.definitionPath}, which differs from the one this install writes.\n`,
        ]),
    ...(plan.notice === undefined ? [] : [`  ${plan.notice}\n`]),
  ].join("");

const formatChange = (
  result: Extract<NodeServiceResult, { applied: boolean }>,
): string => {
  const { applied, plan } = result;
  const installing = plan.operation === "install";
  if (plan.actions.length === 0) {
    return `The background service of profile ${plan.profile} is ${installing ? "already installed and loaded" : "not installed"}; nothing was changed.\n`;
  }
  if (!applied) {
    return `Preview, nothing was changed.\n${formatPlan(plan)}Apply it with '--yes', or confirm this exact plan:\n  maia-node service ${plan.operation} --profile ${plan.profile} --confirm-digest ${plan.digest}\n`;
  }
  return installing
    ? `Installed the background service of profile ${plan.profile} (${plan.label}) and handed it to the service manager to start now and at each login. Check that the Node runs with 'maia-node service show --profile ${plan.profile}'; its log is ${plan.logPath}.\n`
    : `Removed the background service of profile ${plan.profile} (${plan.label}). The Node's state, its log and the installed versions stay.\n`;
};

const withPid = (word: string, pid: number | undefined): string =>
  pid === undefined ? word : `${word} (pid ${String(pid)})`;

/** The file at the definition path: Maia's, another hand's, or none. */
const definitionWord = ({ foreign, installed }: ServiceStatus): string => {
  if (installed) return "installed";
  return foreign === true
    ? "foreign (Maia did not write the definition at the path)"
    : "not installed";
};

/** What the files and the service manager say: installed, loaded, running. */
const formatManager = (status: ServiceStatus): string =>
  `Background service of profile ${status.profile}: ${definitionWord(status)}, ${status.loaded ? "loaded" : "not loaded"}, ${status.running ? withPid("running", status.pid) : "not running"}.\n`;

/** The service manager's words on the first line, the descriptor's on its own row. */
const formatStatus = (status: ServiceStatus): string =>
  [
    formatManager(status),
    row("label", status.label),
    row("definition", status.definitionPath),
    row("executable", status.executable),
    row("log", status.logPath),
    ...(status.pinnedPath === undefined
      ? []
      : [row("PATH", status.pinnedPath)]),
    row(
      "descriptor",
      `${withPid(status.descriptor.state, status.descriptor.pid)} at ${status.descriptor.path}`,
    ),
  ].join("");

const formatStart = (
  result: Extract<NodeServiceResult, { command: "service.start" }>,
): string => {
  if (!result.installed)
    return `No background service of profile ${result.profile} is installed; nothing was started.\n`;
  return result.started
    ? `Asked ${result.manager} to start the background service of profile ${result.profile} (${result.label}).\n`
    : `The background service of profile ${result.profile} (${result.label}) already runs; nothing was started.\n`;
};

/** The text a person reads for a service command's result. */
export const formatService = (result: NodeServiceResult): string => {
  if (result.command === "service.start") return formatStart(result);
  return result.command === "service.show"
    ? formatStatus(result)
    : formatChange(result);
};

type Io = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

type Output = { readonly io: Io; readonly json: boolean };

const reportError = (
  error: {
    readonly code: string;
    readonly message: string;
    readonly reason?: string;
  },
  exitCode: number,
  output: Output,
): number => {
  output.io.stderr(
    output.json
      ? `${JSON.stringify({ error: { ...error, retryable: false }, ok: false })}\n`
      : `maia-node: ${error.message}\nRun 'maia-node --help' for usage.\n`,
  );
  return exitCode;
};

const reportSuccess = (result: NodeServiceResult, output: Output): number => {
  output.io.stdout(
    output.json
      ? `${JSON.stringify({ ok: true, result })}\n`
      : formatService(result),
  );
  return 0;
};

/** A refusal exits 69 and names its reason; a failed step exits 70. */
const reportFailure = (
  error: NodeRuntimeError | ServiceError,
  output: Output,
): number => {
  if (error._tag !== "ServiceError") {
    return reportError(toProtocolError(error), EXIT_SOFTWARE, output);
  }
  const { message, reason } = error;
  const refused = isRefusal(error);
  return reportError(
    { code: refused ? "service_refused" : "service_failed", message, reason },
    refused ? EXIT_UNAVAILABLE : EXIT_SOFTWARE,
    output,
  );
};

type ServiceCommandLineOptions = {
  /** The Maia home; `MAIA_HOME`, else `~/.maia`. */
  readonly home?: string;
  /** The machine to work on; this one when absent. */
  readonly host?: ServiceHost;
  readonly io: Io;
  readonly services?: Layer.Layer<ServiceServices>;
  /** This `maia-node`'s version, which `service start` reports. */
  readonly version: string;
};

/**
 * Runs `maia-node service ...` and returns its exit code: 0, 64 for a usage
 * error, 69 for a refusal (its `reason` names it) and 70 for a failed step.
 */
export const runServiceCommandLine = (
  arguments_: readonly string[],
  {
    home,
    host,
    io,
    services = serviceServicesLayer,
    version,
  }: ServiceCommandLineOptions,
): Effect.Effect<number> => {
  const parsed = parseServiceCommandLine(arguments_);
  const output = { io, json: arguments_.includes("--json") };
  if (typeof parsed === "string") {
    const error = { code: "invalid_argument", message: parsed };
    return Effect.sync(() => reportError(error, EXIT_USAGE, output));
  }
  return (host === undefined ? currentHost(home) : Effect.succeed(host)).pipe(
    Effect.flatMap((machine) => runServiceCommand(parsed, machine, version)),
    Effect.provide(services),
    Effect.map((result) => reportSuccess(result, output)),
    Effect.catch((error) => Effect.sync(() => reportFailure(error, output))),
  );
};
