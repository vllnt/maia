import type {
  Approval,
  ApprovalListResult,
  ApprovalRespondResult,
  ApprovalShowResult,
  InboxItem,
  InboxListResult,
  InboxRespondResult,
  InboxSettleResult,
  InboxShowResult,
  InboxSnoozeResult,
} from "@maiaos/sdk";

import { formatMerged, nodeLines } from "../../../address-space/index.js";
import { formatRows } from "../../../command-line/emit/index.js";
import type { ListedNode } from "../../../fleet/index.js";

export type ApprovalCliResult =
  ApprovalListResult | ApprovalRespondResult | ApprovalShowResult;

/** JSON output is the lossless SDK result; text shows what a person decides on. */
export type CliApprovalResult = {
  readonly command: ApprovalCliResult["method"];
  readonly result: ApprovalCliResult;
};

export const isApprovalResult = (result: {
  readonly command: string;
}): result is CliApprovalResult => result.command.startsWith("approval.");

const indent = (text: string): string =>
  text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

/** Each question of a request that asks up to four, with the option IDs `--answers` takes and the recommended one marked. */
const questionLines = (approval: Approval): readonly string[] =>
  (approval.questions ?? []).flatMap((question, index) => [
    `  question ${String(index + 1)}${question.multiSelect === true ? " (one or more)" : ""}: ${question.question}`,
    ...(question.options ?? []).map(
      (option) =>
        `    ${option.optionId}\t${option.label}${option.recommended === true ? " (recommended)" : ""}${option.description === undefined ? "" : `\t${option.description}`}`,
    ),
  ]);

/** One request in full: what runs or changes, where, why and until when. */
export const describeApproval = (approval: Approval): string =>
  [
    `${approval.approvalId}\t${approval.kind}\t${approval.status}\tsession=${approval.sessionId}\tturn=${approval.turnId}\texpires=${approval.expiresAt}`,
    indent(approval.summary),
    ...(approval.reason === undefined ? [] : [`  reason: ${approval.reason}`]),
    ...(approval.options ?? []).map(
      (option) => `  --option ${option.optionId}\t${option.label}`,
    ),
    ...questionLines(approval),
    ...(approval.resolution === undefined
      ? []
      : [
          `  by ${approval.resolution.actorId} at ${approval.resolution.resolvedAt}${approval.resolution.forSession === true ? " for the Session" : ""}`,
        ]),
  ].join("\n");

const formatList = (result: ApprovalListResult): string =>
  result.items.length === 0
    ? "No worker waits on a person.\n"
    : `${result.items.map(describeApproval).join("\n")}\n`;

/** Every Node's approvals, each labeled with its Node, and each Node that failed. */
export type CliMergedApprovals = {
  readonly items: readonly (Approval & { readonly node: string })[];
  readonly method: "approval.list";
  readonly nodes: readonly ListedNode[];
};

/** Each request's first line starts with its Node; a failed Node prints its own error line. */
export const formatMergedApprovals = ({
  result,
}: {
  readonly result: CliMergedApprovals;
}): string =>
  `${formatList({
    items: result.items.map((item) => ({
      ...item,
      approvalId: `${item.node}\t${item.approvalId}`,
    })),
    method: "approval.list",
  })}${nodeLines(result.nodes)}`;

export const formatApprovalResult = ({ result }: CliApprovalResult): string => {
  if (result.method === "approval.list") return formatList(result);
  return `${describeApproval(result.approval)}\n`;
};

export type InboxCliResult =
  | InboxListResult
  | InboxRespondResult
  | InboxSettleResult
  | InboxShowResult
  | InboxSnoozeResult;

/** JSON output is the lossless SDK result; text shows what a person acts on. */
export type CliInboxResult = {
  readonly command: InboxCliResult["method"];
  readonly result: InboxCliResult;
};

const INBOX_HEADERS = [
  "ITEM",
  "KIND",
  "STATE",
  "SESSION",
  "REVISION",
  "CREATED",
];

/** A secret request names its secret beside its kind, so a person sees what to set. */
const kindCell = (item: InboxItem): string =>
  item.secretName === undefined ? item.kind : `${item.kind} ${item.secretName}`;

const itemRow = (item: InboxItem): string =>
  [
    item.itemId,
    kindCell(item),
    item.snoozedUntil === undefined
      ? item.state
      : `${item.state} until ${item.snoozedUntil}`,
    item.sessionId ?? "-",
    item.revision,
    item.createdAt,
  ].join("\t");

/** Every Node's items, each labeled with its Node, and each Node that failed. */
export type CliMergedInbox = {
  readonly command: "inbox.list";
  readonly result: {
    readonly items: readonly (InboxItem & { readonly node: string })[];
    readonly method: "inbox.list";
    readonly nodes: readonly ListedNode[];
  };
};

const INBOX_TABLE = { empty: "Nothing waits for you.", headers: INBOX_HEADERS };

/** A merged list leads with a NODE column and ends with each Node's failure. */
export const formatMergedInbox = ({ result }: CliMergedInbox): string =>
  formatMerged(result, itemRow, INBOX_TABLE);

/** How a person answers a secret request: with the secret command, never an inbox answer. */
const secretHint = (item: InboxItem): readonly string[] =>
  item.secretName === undefined
    ? []
    : [`Set it with 'maia secret set ${item.secretName}'.`];

type Proposal = NonNullable<InboxShowResult["confirmation"]>;

/** A bot wrote the input: escape what JSON leaves raw and a terminal could act on or hide. */
const inert = (value: unknown): string =>
  JSON.stringify(value).replaceAll(
    /[\u007F-\u009F\p{Cf}\u2028\u2029]/gu,
    (character) =>
      `\\u${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`,
  );

/** A bot's proposal in full: the operation, the bot, what it names and the exact input (B4). */
export const describeProposal = (proposal: Proposal): string =>
  [
    `${proposal.operation}\t${proposal.status}\tproposed by ${proposal.principalId}\texpires=${proposal.expiresAt}`,
    ...proposal.targets.map((target) => `  ${target.type} ${target.id}`),
    ...(proposal.revision === undefined
      ? []
      : [`  at revision ${proposal.revision}`]),
    indent(inert(proposal.input)),
    ...(proposal.resolution === undefined
      ? []
      : [
          `  by ${proposal.resolution.actorId} at ${proposal.resolution.resolvedAt}`,
        ]),
  ].join("\n");

/** The item a person reads, then the request or the proposal it holds. */
const describeItem = (
  item: InboxItem,
  held: {
    readonly approval?: InboxShowResult["approval"];
    readonly confirmation?: Proposal;
  } = {},
) =>
  `${[itemRow(item), ...(held.approval === undefined ? [] : [describeApproval(held.approval)]), ...(held.confirmation === undefined ? [] : [describeProposal(held.confirmation)]), ...secretHint(item)].join("\n")}\n`;

export const formatInboxResult = ({ result }: CliInboxResult): string => {
  switch (result.method) {
    case "inbox.list":
      return formatRows(result.items, itemRow, INBOX_TABLE);
    case "inbox.respond":
    case "inbox.show":
      return describeItem(result.item, result);
    case "inbox.settle":
    case "inbox.snooze":
      return describeItem(result.item);
  }
};
