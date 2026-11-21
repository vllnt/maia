import type {
  PairingConfirmResult,
  PairingPreviewResult,
  PairingShowResult,
} from "@maiaos/sdk";
import type { PairingRedeemSaved } from "@maiaos/sdk/node/effect";

import { fields, formatRows, tab } from "../command-line/emit/index.js";

/** A redemption's result: the credential itself lives in the file alone. */
export type PairingRedeemed = PairingRedeemSaved & {
  readonly credentialFile: string;
};

export type PairingResult =
  | PairingConfirmResult
  | PairingPreviewResult
  | PairingRedeemed
  | PairingShowResult;

/** JSON output is the lossless SDK result; text is one labelled line per field. */
export type CliPairingResult = {
  readonly command: PairingResult["method"];
  readonly result: PairingResult;
};

const changeText = (change: PairingPreviewResult["change"]): string =>
  change.kind === "create"
    ? `mint a one-time code that pairs one client as ${change.role}`
    : `revoke pairing ${change.pairingId}`;

const previewText = (preview: PairingPreviewResult) => {
  const { change, commandId, revision, validUntil } = preview;
  return fields([
    ["Change", changeText(change)],
    ["Command", commandId],
    ["Revision", revision],
    ["Valid until", validUntil],
  ]);
};

/** The one place a code appears: the person who confirmed it reads it once, and a replay never carries it. */
const confirmText = (confirmed: PairingConfirmResult) =>
  fields([
    ["Pairing", confirmed.pairingId],
    ["Role", confirmed.role],
    ["State", confirmed.state],
    ["Code", confirmed.code],
    ["Expires", confirmed.expiresAt],
    [
      "Note",
      confirmed.code === undefined
        ? undefined
        : "Shown once. It pairs one client one time, then it expires.",
    ],
    ["Receipt", confirmed.receiptId],
    ["Revision", confirmed.revision],
  ]);

const showText = ({ pairings }: PairingShowResult) =>
  formatRows(
    pairings,
    ({ clientId, expiresAt, pairingId, role, state }) =>
      tab([pairingId, role, state, clientId ?? "-", expiresAt]),
    {
      empty: "No pairings.",
      headers: ["PAIRING", "ROLE", "STATE", "CLIENT", "EXPIRES"],
    },
  );

const redeemText = (redeemed: PairingRedeemed) =>
  fields([
    ["Paired", redeemed.clientId],
    ["Role", redeemed.role],
    ["Pairing", redeemed.pairingId],
    ["Credential file", redeemed.credentialFile],
    ["Expires", redeemed.expiresAt],
    ["Receipt", redeemed.receiptId],
  ]);

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatPairingResult = ({ result }: CliPairingResult): string => {
  switch (result.method) {
    case "node.pairing.show":
      return showText(result);
    case "node.pairing.preview":
      return previewText(result);
    case "node.pairing.confirm":
      return confirmText(result);
    case "node.pairing.redeem":
      return redeemText(result);
  }
};
