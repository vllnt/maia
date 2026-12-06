import type {
  NodeUpdateApplyConfirmResult,
  NodeUpdateApplyPreviewResult,
  NodeUpdateCheckResult,
  NodeUpdatePauseResult,
  NodeUpdatePolicyGetResult,
  NodeUpdatePolicySetResult,
  NodeUpdateResumeResult,
  NodeUpdateRollbackConfirmResult,
  NodeUpdateRollbackPreviewResult,
  NodeUpdateShowResult,
  NodeUpdateStatusResult,
} from "@maiaos/sdk";

import { cell, fields, formatRows, tab } from "../command-line/emit/index.js";

export type NodeUpdateResult =
  | NodeUpdateApplyConfirmResult
  | NodeUpdateApplyPreviewResult
  | NodeUpdateCheckResult
  | NodeUpdatePauseResult
  | NodeUpdatePolicyGetResult
  | NodeUpdatePolicySetResult
  | NodeUpdateResumeResult
  | NodeUpdateRollbackConfirmResult
  | NodeUpdateRollbackPreviewResult
  | NodeUpdateShowResult
  | NodeUpdateStatusResult;

/** JSON output is the lossless SDK result; text is one labelled line per field. */
export type CliNodeUpdateResult = {
  readonly command: NodeUpdateResult["method"];
  readonly result: NodeUpdateResult;
};

type NodeView = NodeUpdateShowResult["nodes"][number];

const NODE_TABLE = {
  empty: "The updater has no record of a Node yet.",
  headers: ["NODE", "VERSION", "STATE"],
} as const;

/** What the updater holds a Node for, one phrase each; none for a Node with nothing pending. */
export const pendingPhrases = (node: NodeView): readonly string[] => [
  ...(node.installing === undefined ? [] : [`installing ${node.installing}`]),
  ...(node.watching === undefined ? [] : [`watching ${node.watching}`]),
  ...(node.failed === undefined
    ? []
    : [
        node.heldReason === undefined
          ? `rolled back ${node.failed}`
          : `held ${node.failed}`,
      ]),
  ...(node.rollbackRequested === true ? ["rollback requested"] : []),
  ...(node.repair === undefined ? [] : ["repair open"]),
];

const stateOf = (node: NodeView): string => {
  const states = pendingPhrases(node);
  return states.length === 0 ? "-" : states.join(", ");
};

const nodeRow = (node: NodeView): string =>
  tab([cell(node.name), cell(node.version ?? "-"), stateOf(node)]);

/** An open repair holds every update and a held release says why, so their texts show in full under the table. */
export const repairLines = (
  nodes: readonly Pick<NodeView, "heldReason" | "name" | "repair">[],
): string =>
  nodes
    .flatMap(({ heldReason, name, repair }) => [
      ...(heldReason === undefined
        ? []
        : [`Held ${name}: ${cell(heldReason)}\n`]),
      ...(repair === undefined ? [] : [`Repair ${name}: ${cell(repair)}\n`]),
    ])
    .join("");

const showText = (result: NodeUpdateShowResult): string =>
  `${fields([
    ["Updates", result.paused ? "paused" : "running"],
    ["Reason", result.reason],
    ["Revision", result.revision],
  ])}\n${formatRows(result.nodes, nodeRow, NODE_TABLE)}${repairLines(result.nodes)}`;

const previewText = (preview: NodeUpdateRollbackPreviewResult): string =>
  fields([
    [
      "Change",
      `roll ${preview.node} back from ${preview.from} to its last good release at the next update run`,
    ],
    [
      "Effect",
      "restores the database backup its update made; data written since stays in a kept database and is listed in the report",
    ],
    ["Command", preview.commandId],
    ["Revision", preview.revision],
    ["Valid until", preview.validUntil],
  ]);

const confirmText = (result: NodeUpdateRollbackConfirmResult): string =>
  fields([
    [
      "Requested",
      `roll ${result.node} back from ${result.from}; the next update run carries it out, even while updates are paused`,
    ],
    ["Receipt", result.receiptId],
    ["Revision", result.revision],
  ]);

const applyPreviewText = (preview: NodeUpdateApplyPreviewResult): string =>
  fields([
    [
      "Change",
      `install ${preview.to} on ${preview.node}, which runs ${preview.from}, at the next update run`,
    ],
    [
      "Effect",
      "installs only if the channel still names that release then; pause, Node order, the soak wait, busy sessions and the health check still apply, and the request lapses after a day",
    ],
    ["Command", preview.commandId],
    ["Revision", preview.revision],
    ["Valid until", preview.validUntil],
  ]);

const applyConfirmText = (result: NodeUpdateApplyConfirmResult): string =>
  fields([
    [
      "Requested",
      `install ${result.to} on ${result.node}, which runs ${result.from}; the next update run carries it out unless updates are paused`,
    ],
    ["Receipt", result.receiptId],
    ["Revision", result.revision],
  ]);

const stateChangeText = (
  result: NodeUpdatePauseResult | NodeUpdateResumeResult,
): string =>
  fields([
    ["Updates", result.paused ? "paused" : "running"],
    ["Reason", "reason" in result ? result.reason : undefined],
    ["Receipt", result.receiptId],
    ["Revision", result.revision],
  ]);

/** The policy as a person reads it; a file the machine cannot read holds every update back. */
const policyWords = ({
  unreadable,
  value,
}: Pick<NodeUpdatePolicyGetResult, "unreadable" | "value">): string =>
  unreadable === true
    ? `${value} (the policy file is unreadable, so nothing installs by itself)`
    : value;

/** The web app on one line: the release live and the last failed step, either left out when the updater holds none. */
const webWords = (web: NodeUpdateCheckResult["web"]): string | undefined => {
  if (web === null) return undefined;
  const parts = [
    web.live === null
      ? undefined
      : `${web.live.version} live since ${web.live.at}`,
    web.failure === null
      ? undefined
      : `${web.failure.version} failed ${String(web.failure.attempts)} in a row: ${web.failure.text}`,
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join("; ");
};

const checkText = (result: NodeUpdateCheckResult): string =>
  fields([
    ["Running", result.current],
    ["Channel", result.channel],
    ["Available", result.available ?? "none recorded yet"],
    ["Checked", result.checkedAt ?? undefined],
    ["Policy", policyWords(result.policy)],
    ["Updates", result.paused === null ? "running" : "paused"],
    ["Reason", result.paused?.reason],
    ["Node", result.node ?? undefined],
    [
      "Requested",
      result.requested === null
        ? undefined
        : `${result.requested.version} since ${result.requested.at}`,
    ],
    ["Web", webWords(result.web)],
    ["Revision", result.revision],
  ]);

/** Whether an update can restart the Node now on one line: `yes`, or the count of the Sessions that block it and each one listed with its reason. */
const idleWords = ({
  blocking,
  blockingTotal,
  idle,
}: NodeUpdateStatusResult): string => {
  if (idle) return "yes";
  const count =
    blockingTotal === 1
      ? "1 Session blocks an update"
      : `${String(blockingTotal)} Sessions block an update`;
  const cut =
    blocking.length < blockingTotal
      ? `, the first ${String(blocking.length)}`
      : "";
  const listed = blocking
    .map(({ sessionId, why }) => `${sessionId} (${why})`)
    .join(", ");
  return `no, ${count}${cut}: ${listed}`;
};

const statusText = (result: NodeUpdateStatusResult): string =>
  fields([
    ["Idle", idleWords(result)],
    [
      "Waiting",
      result.waiting === null
        ? undefined
        : `${result.waiting.version} since ${result.waiting.since}`,
    ],
  ]);

const policyText = (result: NodeUpdatePolicyGetResult): string =>
  fields([
    ["Policy", policyWords(result)],
    ["Revision", result.revision],
  ]);

const policySetText = (result: NodeUpdatePolicySetResult): string =>
  fields([
    ["Policy", result.value],
    ["Receipt", result.receiptId],
    ["Revision", result.revision],
  ]);

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatNodeUpdateResult = ({
  result,
}: CliNodeUpdateResult): string => {
  switch (result.method) {
    case "node.update.show":
      return showText(result);
    case "node.update.check":
      return checkText(result);
    case "node.update.status":
      return statusText(result);
    case "node.update.policy.get":
      return policyText(result);
    case "node.update.policy.set":
      return policySetText(result);
    case "node.update.pause":
    case "node.update.resume":
      return stateChangeText(result);
    case "node.update.rollback.preview":
      return previewText(result);
    case "node.update.rollback.confirm":
      return confirmText(result);
    case "node.update.apply.preview":
      return applyPreviewText(result);
    case "node.update.apply.confirm":
      return applyConfirmText(result);
  }
};
