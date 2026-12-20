import type { ServicePlan, ServiceStatus } from "../../service/index.js";

import type { NodeServiceResult } from "./run.js";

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
