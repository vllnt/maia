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

/** Where the Node may send the secret: its origin and header, or nowhere. */
const destination = ({ header, origin }: SecretResult): string =>
  origin === undefined
    ? "sent nowhere"
    : `sent to ${origin} in ${header ?? ""}`;

/** One line a person reads: the preview's secret, destination and expiry, or the receipt of a set. */
export const formatSecretResult = ({ result }: CliSecretResult): string => {
  switch (result.method) {
    case "secret.set.preview":
      return `${tab([result.name, destination(result), `expected revision ${result.expectedRevision}`, `valid until ${result.expiresAt}`])}\n`;
    case "secret.set.confirm":
      return `${tab([result.name, "set", result.receipt.receiptId, result.delivery])}\n`;
  }
};
