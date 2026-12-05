import type {
  SecretSetConfirmResult,
  SecretSetPreviewResult,
} from "@maiaos/sdk";

import { tab } from "../../command-line/emit/index.js";

export type SecretResult = SecretSetConfirmResult | SecretSetPreviewResult;

/** JSON output is the lossless SDK result: a name, a receipt and a digest, never a value. */
export type CliSecretResult = {
  readonly command: SecretResult["method"];
  readonly result: SecretResult;
};

/**
 * Who may use the secret: the Sessions of one Workspace and Project. A set
 * that names no scope and answers no open card reaches no Session.
 */
const users = ({ projectId, workspaceId }: SecretResult): string =>
  workspaceId === undefined || projectId === undefined
    ? "reaches no Session"
    : `used by Sessions of ${workspaceId} in ${projectId}`;

/** Where the Node may send the secret and for whom: its origin, header and scope, or nowhere. */
const destination = (result: SecretResult): string =>
  result.origin === undefined
    ? "sent nowhere, reaches no Session"
    : `sent to ${result.origin} in ${result.header ?? ""}, ${users(result)}`;

/** One line a person reads: the preview's secret, destination and expiry, or the receipt of a set. */
export const formatSecretResult = ({ result }: CliSecretResult): string => {
  switch (result.method) {
    case "secret.set.preview":
      return `${tab([result.name, destination(result), `expected revision ${result.expectedRevision}`, `valid until ${result.expiresAt}`])}\n`;
    case "secret.set.confirm":
      return `${tab([result.name, "set", result.receipt.receiptId, result.delivery])}\n`;
  }
};
