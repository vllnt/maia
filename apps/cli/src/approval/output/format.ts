import type {
  Approval,
  ApprovalListResult,
  ApprovalRespondResult,
  ApprovalShowResult,
} from "@maiaos/sdk";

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

/** One request in full: what runs or changes, where, why and until when. */
export const describeApproval = (approval: Approval): string =>
  [
    `${approval.approvalId}\t${approval.kind}\t${approval.status}\tsession=${approval.sessionId}\tturn=${approval.turnId}\texpires=${approval.expiresAt}`,
    indent(approval.summary),
    ...(approval.reason === undefined ? [] : [`  reason: ${approval.reason}`]),
    ...(approval.options ?? []).map(
      (option) => `  --option ${option.optionId}\t${option.label}`,
    ),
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

export const formatApprovalResult = ({ result }: CliApprovalResult): string => {
  if (result.method === "approval.list") return formatList(result);
  return `${describeApproval(result.approval)}\n`;
};
