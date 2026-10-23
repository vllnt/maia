import type { TeamWorkspaceBootstrapPreviewResult } from "@maiaos/sdk";

export const confirmationFrame = (
  preview: Pick<
    TeamWorkspaceBootstrapPreviewResult,
    "commandId" | "inputDigest" | "nodeEpoch" | "previewId"
  >,
): string =>
  JSON.stringify({
    commandId: preview.commandId,
    inputDigest: preview.inputDigest,
    nodeEpoch: preview.nodeEpoch,
    previewId: preview.previewId,
  });

export const confirmationPhrase = (
  preview: Pick<TeamWorkspaceBootstrapPreviewResult, "previewId">,
): string => `YES ${preview.previewId}`;
