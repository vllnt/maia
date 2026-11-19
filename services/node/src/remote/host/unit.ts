import { MANAGED_HEADER } from "./facts.js";
import type { ServiceDefinition } from "./plan.js";
import { isPlainAbsolutePath, PROFILE_PATTERN, shellQuote } from "./quote.js";

/**
 * Variables a login or user-manager environment could inject: Node.js
 * options, and the Node's test mode, which would redirect its runtime root.
 */
const NODE_ENVIRONMENT = [
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "MAIA_NODE_TEST_MODE",
  "MAIA_NODE_TEST_RUNTIME_ROOT",
];

/** The shell line that drops them before the pinned runtime runs. */
export const UNSET_NODE_ENVIRONMENT = `unset ${NODE_ENVIRONMENT.join(" ")}`;

/**
 * Directives for the user service. `Delegate=yes` with `DelegateSubgroup=node`
 * hands the Node a cgroup subtree for its process host, as the Linux host
 * requires. Each sandboxing directive below works in a user manager without
 * user namespaces. The unit omits `MemoryDenyWriteExecute` because V8 needs
 * a JIT, and `ProtectHome`/`PrivateTmp` because they would hide the user's
 * repositories from the workers the Node runs.
 */
const SERVICE_DIRECTIVES = [
  "Type=simple",
  "Restart=on-failure",
  "RestartSec=5",
  "TimeoutStopSec=30",
  "KillMode=mixed",
  "Delegate=yes",
  "DelegateSubgroup=node",
  "UMask=0077",
  "LimitCORE=0",
  "NoNewPrivileges=yes",
  "LockPersonality=yes",
  "RestrictRealtime=yes",
  "RestrictSUIDSGID=yes",
  "SystemCallArchitectures=native",
  `UnsetEnvironment=${NODE_ENVIRONMENT.join(" ")}`,
] as const;

/** The file in the profile directory that holds one epoch second per crash of the Node. */
export const CRASH_LEDGER = "crashes";

/**
 * Systemd runs this after every exit of the Node process, clean or not.
 * `$$` and `%%` are systemd's escapes for `$` and `%`. A crash is any result
 * but a clean stop, and the supervisor, not the Node, records it, so a release
 * that fails before it can log still counts.
 */
const crashRecorder = (workingDirectory: string): string =>
  `ExecStopPost=/bin/sh -c '[ "$$SERVICE_RESULT" = success ] || date +%%s >> ${workingDirectory}/${CRASH_LEDGER}'`;

const ENVIRONMENT_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;
const ENVIRONMENT_VALUE_PATTERN = /^[A-Za-z0-9._/:-]{1,1024}$/u;
const OPTION_PATTERN = /^--?[a-z]+$/u;

/**
 * The unit file holds values without escaping, so every value must be a
 * plain path, option or profile name. Rendering refuses anything else.
 */
export const isRenderable = (service: ServiceDefinition): boolean =>
  [
    service.entryPath,
    service.launcherPath,
    service.unitPath,
    service.workingDirectory,
    ...service.execStart.filter((word) => word.startsWith("/")),
  ].every((path) => isPlainAbsolutePath(path)) &&
  service.execStart
    .filter((word) => !word.startsWith("/"))
    .every((word) => OPTION_PATTERN.test(word) || PROFILE_PATTERN.test(word)) &&
  service.environment.every(
    ([name, value]) =>
      ENVIRONMENT_NAME_PATTERN.test(name) &&
      ENVIRONMENT_VALUE_PATTERN.test(value),
  );

const requireRenderable = (service: ServiceDefinition): void => {
  if (!isRenderable(service)) {
    throw new TypeError("The service definition holds an unsafe value.");
  }
};

/**
 * The systemd user unit. It runs the fixed entry point through the `current`
 * link, so its text names no release: a switch rewrites nothing here.
 */
export const renderUnit = (
  service: ServiceDefinition,
  description: string,
): string => {
  requireRenderable(service);
  return [
    MANAGED_HEADER,
    "[Unit]",
    `Description=${description.replaceAll(/[^A-Za-z0-9 ._-]/gu, "")}`,
    "StartLimitIntervalSec=300",
    "StartLimitBurst=5",
    "",
    "[Service]",
    `WorkingDirectory=${service.workingDirectory}`,
    `ExecStart=${[service.entryPath, "--desktop", "--profile", profileOf(service)].join(" ")}`,
    ...SERVICE_DIRECTIVES,
    crashRecorder(service.workingDirectory),
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
};

const profileOf = (service: ServiceDefinition): string =>
  service.execStart.at(-1) ?? "";

/**
 * `profiles/<name>/bridge`: the remote end of the SSH stdio bridge. It runs
 * the fixed entry point, so it uses the same runtime, release and environment
 * as the unit and reads the running Node's own descriptor and credential;
 * neither leaves the host. Like the unit, it names no release.
 */
export const renderLauncher = (service: ServiceDefinition): string => {
  requireRenderable(service);
  return [
    "#!/bin/sh",
    `${MANAGED_HEADER}: the SSH stdio bridge to this Node.`,
    `exec ${shellQuote(service.entryPath)} bridge --profile ${shellQuote(profileOf(service))}`,
    "",
  ].join("\n");
};

/**
 * `versions/<id>/launch`: the entry script of one release. The `current`
 * link makes it the unit's and the bridge's entry point. It drops the
 * Node.js variables a login may set, sets the release's environment and runs
 * its bundle on the pinned runtime with the arguments it receives.
 */
export const renderReleaseLaunch = (service: ServiceDefinition): string => {
  requireRenderable(service);
  const runtime = service.execStart.at(0) ?? "";
  const bundle = service.execStart.at(1) ?? "";
  return [
    "#!/bin/sh",
    `${MANAGED_HEADER}: the entry point of one release.`,
    UNSET_NODE_ENVIRONMENT,
    ...service.environment.map(
      ([name, value]) => `export ${name}=${shellQuote(value)}`,
    ),
    `exec ${shellQuote(runtime)} ${shellQuote(bundle)} "$@"`,
    "",
  ].join("\n");
};

/**
 * The release's `bin/maia`: runs the release's CLI bundle on the pinned
 * runtime by absolute path, so a `node` earlier on the unit's PATH, such as
 * an executor's interpreter, never runs it.
 */
export const renderCliLauncher = (input: {
  readonly cli: string;
  readonly runtime: string;
}): string => {
  if (!isPlainAbsolutePath(input.cli) || !isPlainAbsolutePath(input.runtime)) {
    throw new TypeError("The CLI launcher needs plain absolute paths.");
  }
  return [
    "#!/bin/sh",
    `${MANAGED_HEADER}: the maia CLI of this release.`,
    UNSET_NODE_ENVIRONMENT,
    `exec ${shellQuote(input.runtime)} ${shellQuote(input.cli)} "$@"`,
    "",
  ].join("\n");
};
