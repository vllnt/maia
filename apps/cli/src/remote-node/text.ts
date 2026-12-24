import {
  EXECUTOR_IDS,
  type RemoteNodeExecutor,
  type RemoteNodeInstallPlan,
  type RemoteNodeInstallPreviewResult,
  type RemoteNodeRecord,
  type RemoteNodeRegisterPreviewResult,
} from "@maiaos/sdk";

import { cell, formatRows } from "../command-line/emit/index.js";
import { pendingPhrases, repairLines } from "../node-update/index.js";

import type { Reachability } from "./reachability.js";
import type { NodeReading } from "./reading/index.js";

type Blocker = Extract<
  RemoteNodeInstallPreviewResult,
  { state: "blocked" }
>["blockers"][number];

/**
 * Lines a person reads. Each line passes through `cell`, so text a host chose
 * never ends its line, starts another or moves the cursor.
 */
const textLines = (lines: readonly string[]): string =>
  `${lines.map(cell).join("\n")}\n`;

const mebibytes = (bytes: number): string =>
  `${(bytes / 1_048_576).toFixed(1)} MiB`;

const executorLine = (executor: RemoteNodeExecutor): string => {
  const name = executor.executor === EXECUTOR_IDS.codex ? "codex " : "claude";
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
  return textLines([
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
  ]);
};

const blockerLines = ({
  code,
  message,
  remedy,
}: Blocker): readonly string[] => [
  `  - ${code}: ${message}`,
  ...(remedy === undefined ? [] : [`    ${remedy}`]),
];

export const planText = (preview: RemoteNodeInstallPreviewResult): string => {
  if (preview.state === "ready") return readyPlan(preview);
  if (preview.state === "probing") return "Still probing.\n";
  return textLines([
    `The host cannot run a contained Maia Node (${preview.facts.distro || preview.facts.os}, Linux ${preview.facts.kernel}):`,
    ...preview.blockers.flatMap(blockerLines),
  ]);
};

/** What a register records: the Node as it greeted, nothing installed. */
export const registerPlanText = ({
  name,
  plan,
}: RemoteNodeRegisterPreviewResult): string =>
  textLines([
    `Register ${name}: maia-node ${plan.maiaVersion} running on ${plan.host}, profile ${plan.profile}`,
    `  bridge   ${plan.launcherPath}`,
    `  instance ${plan.instanceId}`,
  ]);

const stateLines = (node: RemoteNodeRecord): readonly string[] => [
  `${node.name} is ${node.state}.`,
  ...(node.error === undefined
    ? []
    : [`  ${node.error.code}: ${node.error.message}`]),
];

export const installedText = (node: RemoteNodeRecord): string =>
  textLines(
    node.state === "ready"
      ? [
          `${node.name} is ready: maia-node ${node.maiaVersion ?? "?"} on ${node.host}.`,
          `Next: maia --node ${node.name} status`,
        ]
      : stateLines(node),
  );

export const removedText = (node: RemoteNodeRecord): string => {
  if (node.state === "removed" && node.origin === "registered")
    return textLines([
      `${node.name} is forgotten; the Node on ${node.host} keeps running.`,
    ]);
  return textLines(
    node.state === "removed"
      ? [
          `${node.name} is removed from ${node.host}.`,
          ...(node.remaining === undefined || node.remaining.length === 0
            ? []
            : [`  Kept on the host: ${node.remaining.join(", ")}`]),
        ]
      : stateLines(node),
  );
};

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
  "UPDATE",
  "HEALTH",
  "TREES",
  "READING",
  "PRESSURE",
  "SESSIONS",
  "CPU USED",
  "LOAD/CPU",
  "CORES",
  "MEM FREE",
  "DISK FREE",
  "OBSERVED",
  "REACHABLE",
];

const percent = (value: number | undefined): string =>
  value === undefined ? "-" : `${value.toFixed(0)}%`;

const storageCell = (share?: number, free?: number, total?: number): string =>
  free === undefined && total === undefined
    ? percent(share)
    : `${percent(share)} (${free?.toFixed(1) ?? "-"}/${total?.toFixed(1) ?? "-"} GiB)`;

/** What a Node measured of itself; `unknown` and dashes for a Node that gave no reading. */
const readingCells = (reading: NodeReading): readonly string[] =>
  reading.state === "unknown"
    ? ["unknown", "-", "-", "-", "-", "-", "-", "-", "-"]
    : [
        reading.state,
        reading.pressure === undefined
          ? "unknown"
          : [reading.pressure.level, ...reading.pressure.resources].join(" "),
        String(reading.activeSessions ?? "-"),
        percent(reading.cpuUsedPercent),
        reading.loadPerCpu?.toFixed(2) ?? "-",
        String(reading.cpuCores ?? "-"),
        storageCell(
          reading.memoryAvailablePercent,
          reading.memoryAvailableGib,
          reading.memoryTotalGib,
        ),
        storageCell(
          reading.diskFreePercent,
          reading.diskFreeGib,
          reading.diskTotalGib,
        ),
        reading.observedAt,
      ];

/** What this CLI sees now: a ready host that did not answer is not ready. */
const observedState = ({
  reachability,
  state,
}: RemoteNodeRecord & { readonly reachability: Reachability }): string => {
  if (state !== "ready" || reachability.state === "reachable") return state;
  return reachability.state === "stale" ? "stale" : "unreachable";
};

/** A registered Node with what this CLI observed of it. */
export type ListedRemoteNode = RemoteNodeRecord & {
  readonly reachability: Reachability;
  readonly reading: NodeReading;
};

type NodeUpdate = NonNullable<RemoteNodeRecord["update"]>;

/**
 * What the updater says about a Node, in the words `node update show` uses:
 * `-` when it holds no record of the Node, `unknown` when it cannot say (the
 * reason follows the table), `idle` when it holds nothing for the Node.
 */
const updateCell = (update: NodeUpdate | undefined): string => {
  if (update === undefined) return "-";
  if (update.state === "unknown") return "unknown";
  const phrases = [
    ...pendingPhrases(update),
    ...(update.paused ? ["paused"] : []),
  ];
  return phrases.length === 0 ? "idle" : phrases.join(", ");
};

/**
 * What a person needs under the table: each open repair in full, and why an
 * update state is unknown, once for the Nodes that share the reason.
 */
const updateNotes = (
  listed: readonly Pick<RemoteNodeRecord, "name" | "update">[],
): string => {
  const unknownFor = listed.reduce(
    (groups, { name, update }) =>
      update?.state === "unknown"
        ? groups.set(update.reason, [
            ...(groups.get(update.reason) ?? []),
            name,
          ])
        : groups,
    new Map<string, string[]>(),
  );
  const repairs = repairLines(
    listed.flatMap(({ name, update }) =>
      update?.state === "recorded" ? [{ ...update, name }] : [],
    ),
  );
  return `${repairs}${[...unknownFor]
    .map(
      ([reason, names]) =>
        `Update unknown for ${names.join(", ")}: ${cell(reason)}\n`,
    )
    .join("")}`;
};

/**
 * The version a Node reported when it greeted, else the one recorded for it.
 * `0.0.0` is the placeholder of a build with no release version.
 */
const versionCell = ({
  maiaVersion,
  reachability,
}: ListedRemoteNode): string => {
  const version =
    "version" in reachability ? reachability.version : maiaVersion;
  return version === undefined || version === "0.0.0" ? "-" : version;
};

const listRow = (node: ListedRemoteNode): string =>
  [
    node.name,
    node.host,
    observedState(node),
    versionCell(node),
    updateCell(node.update),
    ...loadCells(node.reachability),
    ...readingCells(node.reading),
    reachabilityText(node.reachability),
  ]
    .map(cell)
    .join("\t");

/** This machine's Node, which `node list` reads through its own connection. */
export type LocalListing = {
  readonly name: string;
  readonly reading: NodeReading;
  readonly update?: NodeUpdate;
};

const localRow = ({ name, reading, update }: LocalListing): string =>
  [
    name,
    "-",
    reading.state === "unknown" ? "unreachable" : "ready",
    reading.state === "unknown" ? "-" : (reading.version ?? "-"),
    updateCell(update),
    reading.state === "unknown" ? "-" : reading.lifecycle,
    "-",
    ...readingCells(reading),
    reading.state === "unknown" ? `unknown: ${reading.reason}` : "this machine",
  ]
    .map(cell)
    .join("\t");

/** A Node this client paired with: its origin stands where a host would. */
export type PairedListing = {
  readonly name: string;
  readonly origin: string;
  readonly reading: NodeReading;
  readonly role: string;
};

const pairedRow = ({ name, origin, reading, role }: PairedListing): string =>
  [
    name,
    origin,
    reading.state === "unknown" ? "unreachable" : "ready",
    reading.state === "unknown" ? "-" : (reading.version ?? "-"),
    "-",
    reading.state === "unknown" ? "-" : reading.lifecycle,
    "-",
    ...readingCells(reading),
    reading.state === "unknown"
      ? `unknown: ${reading.reason}`
      : `paired (${role})`,
  ]
    .map(cell)
    .join("\t");

const NO_REMOTE_NODES =
  "No remote Nodes. Add one with: maia node install <host>, or pair one: maia node pair redeem <origin> --name <name>\n";

/** This machine's row first, a row for each remote Node, then one for each paired Node; a hint when there is none. */
export const listText = (
  nodes: readonly ListedRemoteNode[],
  local: LocalListing,
  paired: readonly PairedListing[] = [],
): string =>
  `${formatRows(
    [localRow(local), ...nodes.map(listRow), ...paired.map(pairedRow)],
    (row) => row,
    { empty: "", headers: LIST_HEADERS },
  )}${updateNotes([local, ...nodes])}${nodes.length + paired.length === 0 ? NO_REMOTE_NODES : ""}`;
