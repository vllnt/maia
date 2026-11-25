import type {
  PrincipalConfirmResult,
  PrincipalPreviewResult,
  PrincipalShowResult,
} from "@maiaos/sdk";

import { fields, formatRows, tab } from "../command-line/emit/index.js";

export type PrincipalResult =
  PrincipalConfirmResult | PrincipalPreviewResult | PrincipalShowResult;

/** JSON output is the lossless SDK result; text is one labelled line per field. */
export type CliPrincipalResult = {
  readonly command: PrincipalResult["method"];
  readonly result: PrincipalResult;
};

const changeText = (change: PrincipalPreviewResult["change"]): string =>
  change.kind === "create"
    ? `add the bot ${change.name} with the role ${change.role}`
    : `revoke principal ${change.principalId}`;

const previewText = (preview: PrincipalPreviewResult) => {
  const { change, commandId, revision, validUntil } = preview;
  return fields([
    ["Change", changeText(change)],
    ["Command", commandId],
    ["Revision", revision],
    ["Valid until", validUntil],
  ]);
};

/** The one place a token appears: the person who confirmed it reads it once, and a replay never carries it. */
const confirmText = (confirmed: PrincipalConfirmResult) =>
  fields([
    ["Principal", confirmed.principalId],
    ["Name", confirmed.name],
    ["Role", confirmed.role],
    ["State", confirmed.state],
    ["Token", confirmed.token],
    [
      "Note",
      confirmed.token === undefined
        ? undefined
        : "Shown once. The Node keeps a digest, so a lost token needs a new bot.",
    ],
    ["Receipt", confirmed.receiptId],
    ["Revision", confirmed.revision],
  ]);

const showText = ({ principals }: PrincipalShowResult) =>
  formatRows(
    principals,
    ({ createdAt, name, principalId, role, state }) =>
      tab([principalId, name, role, state, createdAt]),
    {
      empty: "No principals.",
      headers: ["PRINCIPAL", "NAME", "ROLE", "STATE", "CREATED"],
    },
  );

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatPrincipalResult = ({
  result,
}: CliPrincipalResult): string => {
  switch (result.method) {
    case "node.principal.show":
      return showText(result);
    case "node.principal.preview":
      return previewText(result);
    case "node.principal.confirm":
      return confirmText(result);
  }
};
