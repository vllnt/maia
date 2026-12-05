import type {
  ApprovalGrants,
  ProjectGuard,
  ProjectGuardConfirmResult,
  ProjectGuardPreviewResult,
  ProjectGuardShowResult,
  SessionGuardLimits,
} from "@maiaos/sdk";

export type ProjectGuardResult =
  | ProjectGuardConfirmResult
  | ProjectGuardPreviewResult
  | ProjectGuardShowResult;

/** JSON output is the lossless SDK result; text is one line per guard. */
export type CliProjectGuardResult = {
  readonly command: ProjectGuardResult["method"];
  readonly result: ProjectGuardResult;
};

export const isProjectGuardResult = (result: {
  readonly command: string;
}): result is CliProjectGuardResult =>
  result.command.startsWith("project.guard.");

const limitCells = (limits: SessionGuardLimits): readonly string[] => [
  `maxDepth=${String(limits.maxDepth)}`,
  `maxLiveChildren=${String(limits.maxLiveChildren)}`,
  `maxMessagesPerMinute=${String(limits.maxMessagesPerMinute)}`,
  `maxLeasesPerSession=${String(limits.maxLeasesPerSession)}`,
];

const grantCells = (grants: ApprovalGrants): readonly string[] => [
  `approvalCoordinator=${grants.coordinator}`,
];

const guardLine = (guard: ProjectGuard): string =>
  [
    guard.projectId,
    `source=${guard.source}`,
    `revision=${guard.revision}`,
    ...limitCells(guard.limits),
    ...grantCells(guard.approvalGrants),
    `browserNetwork=${guard.browserNetwork}`,
  ].join("\t");

/**
 * The current guard, then the proposed limits with the command id and expiry.
 * Human text never carries the preview proof; `--json` does, for confirmation.
 */
const previewLines = (result: ProjectGuardPreviewResult): string =>
  [
    `${guardLine(result.current)}\tcurrent`,
    [
      result.projectId,
      "proposed",
      ...limitCells(result.limits),
      ...grantCells(result.approvalGrants),
      `browserNetwork=${result.browserNetwork}`,
      `command=${result.commandId}`,
      `expires=${result.expiresAt}`,
    ].join("\t"),
  ].join("\n");

const formatLines = (result: ProjectGuardResult): string => {
  switch (result.method) {
    case "project.guard.show":
      return guardLine(result.guard);
    case "project.guard.preview":
      return previewLines(result);
    case "project.guard.confirm":
      return `${guardLine(result.guard)}\t${result.receipt.receiptId}\t${result.delivery}`;
  }
};

export const formatProjectGuardResult = ({
  result,
}: CliProjectGuardResult): string => `${formatLines(result)}\n`;
