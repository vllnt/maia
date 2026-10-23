import type {
  TeamWorkspaceBootstrapApplyResult,
  TeamWorkspaceBootstrapPreviewResult,
} from "@maiaos/sdk";

export type BootstrapPreviewView = {
  readonly ownerDisplayName: string;
  readonly preview: TeamWorkspaceBootstrapPreviewResult;
  readonly profile: string;
  readonly workspaceName: string;
};

const LABEL_WIDTH = 16;

const row = (label: string, value: string): string =>
  `  ${label.padEnd(LABEL_WIDTH)}${value}`;

export const describePreview = ({
  ownerDisplayName,
  preview,
  profile,
  workspaceName,
}: BootstrapPreviewView): string =>
  [
    "Bootstrap the first owner of this Node. This cannot be repeated or undone.",
    row("profile", profile),
    row("node", `${preview.nodeId} (epoch ${preview.nodeEpoch})`),
    row("owner", `${JSON.stringify(ownerDisplayName)} as ${preview.userId}`),
    row("device", preview.deviceId),
    row("client", preview.clientId),
    row(
      "team workspace",
      `${JSON.stringify(workspaceName)} as ${preview.teamWorkspaceId}`,
    ),
    row("role", preview.role),
    row("command", preview.commandId),
    row("digest", preview.inputDigest),
    row("preview", preview.previewId),
    row("expires", preview.expiresAt),
  ].join("\n");

export type BootstrapOutput = {
  readonly command: TeamWorkspaceBootstrapApplyResult["method"];
  readonly result: TeamWorkspaceBootstrapApplyResult;
};

export const toBootstrapOutput = (
  result: TeamWorkspaceBootstrapApplyResult,
): BootstrapOutput => ({ command: result.method, result });

export const formatBootstrapOutput = ({ result }: BootstrapOutput): string =>
  `${[
    `bootstrapped\t${result.delivery}`,
    `node\t${result.nodeId}`,
    `owner\t${result.userId}`,
    `device\t${result.deviceId}`,
    `client\t${result.clientId}`,
    `team workspace\t${result.teamWorkspaceId}`,
    `role\t${result.role}`,
    `receipt\t${result.receipt.receiptId}`,
  ].join("\n")}\n`;
