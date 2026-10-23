import type {
  RemoteNodeExecutor,
  RemoteNodeInstallPlan,
  RemoteNodeInstallPreviewResult,
  RemoteNodeRecord,
} from "@maiaos/sdk";

import { formatRows } from "../command-line/index.js";

import type { Reachability } from "./reachability.js";

/** C0, DEL and C1 controls but tab and newline, and the bidirectional controls. */
const CONTROL = /[^\P{Cc}\t\n]|[‎‏‪-‮⁦-⁩]/gu;

/** Host-supplied text never moves the terminal: every control but tab and newline becomes `?`. */
const printable = (text: string): string => text.replaceAll(CONTROL, "?");

const mebibytes = (bytes: number): string =>
  `${(bytes / 1_048_576).toFixed(1)} MiB`;

const executorLine = (executor: RemoteNodeExecutor): string => {
  const name = executor.executor === "codex-cli" ? "codex " : "claude";
  if (executor.state === "unavailable")
    return `  ${name}   unavailable: ${executor.reason ?? "unknown"}`;
  const interpreter =
    executor.interpreter === undefined
      ? ""
      : ` (node ${executor.interpreter.path})`;
  return `  ${name}   ${executor.path ?? ""} sha256:${(executor.sha256 ?? "").slice(0, 12)}${interpreter}`;
};

const changeLines = (plan: RemoteNodeInstallPlan): readonly string[] =>
  plan.executorChanges.map(
    (change) =>
      `  changed  ${change.executor}: ${change.from?.path ?? "none"} -> ${change.to?.path ?? "none"}`,
  );

const readyPlan = (
  preview: Extract<RemoteNodeInstallPreviewResult, { state: "ready" }>,
): string => {
  const { name, plan } = preview;
  return [
    `Plan (${plan.mode}) for ${name}: maia-node ${plan.maiaVersion}, release ${plan.releaseId}, upload ${mebibytes(plan.uploadBytes)}`,
    `  root     ${plan.root}  profile ${plan.profile}  unit ${plan.unitName}`,
    `  bridge   ${plan.launcherPath}`,
    `  PATH     ${plan.path}`,
    `  maia     ${plan.cli.path} (worker MCP; maia.mjs sha256:${plan.cli.sha256.slice(0, 12)})`,
    ...plan.executors.map(executorLine),
    ...changeLines(plan),
    ...(plan.prune.releases.length === 0
      ? []
      : [`  prune    ${plan.prune.releases.join(", ")}`]),
    "",
  ].join("\n");
};

export const planText = (preview: RemoteNodeInstallPreviewResult): string => {
  if (preview.state === "ready") return printable(readyPlan(preview));
  if (preview.state === "probing") return "Still probing.\n";
  return printable(
    [
      `The host cannot run a contained Maia Node (${preview.facts.distro || preview.facts.os}, Linux ${preview.facts.kernel}):`,
      ...preview.blockers.map(
        (blocker) =>
          `  - ${blocker.code}: ${blocker.message}${blocker.remedy === undefined ? "" : `\n    ${blocker.remedy}`}`,
      ),
      "",
    ].join("\n"),
  );
};

const errorLine = (node: RemoteNodeRecord): string =>
  node.error === undefined
    ? ""
    : `\n  ${node.error.code}: ${node.error.message}`;

export const installedText = (node: RemoteNodeRecord): string =>
  printable(
    node.state === "ready"
      ? `${node.name} is ready: maia-node ${node.maiaVersion ?? "?"} on ${node.host}.\nNext: maia --node ${node.name} status\n`
      : `${node.name} is ${node.state}.${errorLine(node)}\n`,
  );

export const removedText = (node: RemoteNodeRecord): string =>
  printable(
    node.state === "removed"
      ? `${node.name} is removed from ${node.host}.${node.remaining === undefined || node.remaining.length === 0 ? "" : `\n  Kept on the host: ${node.remaining.join(", ")}`}\n`
      : `${node.name} is ${node.state}.${errorLine(node)}\n`,
  );

const reachabilityText = (reachability: Reachability): string =>
  reachability.state === "reachable"
    ? `reachable pid ${String(reachability.pid)} ${String(reachability.latencyMs)} ms`
    : `${reachability.state}: ${reachability.reason}`;

/** What a Node said about itself when it greeted; `-` for a host that did not. */
const loadCells = (reachability: Reachability): readonly string[] =>
  reachability.state === "reachable"
    ? [
        `${reachability.lifecycle} ${reachability.pressure}`,
        `${String(reachability.trees.used)}/${String(reachability.trees.capacity)}`,
      ]
    : ["-", "-"];

const LIST_HEADERS = [
  "NODE",
  "HOST",
  "STATE",
  "VERSION",
  "HEALTH",
  "TREES",
  "REACHABLE",
];

const listRow = (
  node: RemoteNodeRecord & { readonly reachability: Reachability },
): string =>
  [
    node.name,
    node.host,
    node.state,
    node.maiaVersion ?? "-",
    ...loadCells(node.reachability),
    reachabilityText(node.reachability),
  ].join("\t");

export const listText = (
  nodes: readonly (RemoteNodeRecord & {
    readonly reachability: Reachability;
  })[],
): string =>
  printable(
    formatRows(nodes, listRow, {
      empty:
        "No remote Nodes. Add one with: maia node install <host> --release <file> --node-runtime <file>",
      headers: LIST_HEADERS,
    }),
  );
