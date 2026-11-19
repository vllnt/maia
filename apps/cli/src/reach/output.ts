import type {
  ReachConfirmResult,
  ReachPreviewResult,
  ReachShowResult,
} from "@maiaos/sdk";

import { fields } from "../command-line/emit/index.js";

export type ReachResult =
  ReachConfirmResult | ReachPreviewResult | ReachShowResult;

/** JSON output is the lossless SDK result; text is one labelled line per field. */
export type CliReachResult = {
  readonly command: ReachResult["method"];
  readonly result: ReachResult;
};

const address = (bind: ReachShowResult["bind"]): string | undefined =>
  bind === undefined ? undefined : `${bind.address}:${String(bind.port)}`;

const outcome = ({ code, state }: Pick<ReachShowResult, "code" | "state">) =>
  code === undefined ? state : `${state} (${code})`;

/** D-238: the listener serves HTTP without TLS. The Node names that in the preview's `transport`, and every projection renders its warning from that field. */
export const transportWarning = (transport: unknown): string | undefined =>
  transport === "cleartext-http"
    ? "unencrypted HTTP, no TLS; use it on an encrypted overlay or a trusted segment only"
    : undefined;

const previewText = (preview: ReachPreviewResult) => {
  const { change, commandId, revision, transport, validUntil } = preview;
  return fields([
    [
      "Change",
      change.bind === undefined
        ? "stop listening beyond loopback"
        : `listen on ${address(change.bind) ?? ""} behind the operator credential`,
    ],
    ["Warning", transportWarning(transport)],
    ["Command", commandId],
    ["Revision", revision],
    ["Valid until", validUntil],
  ]);
};

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatReachResult = ({ result }: CliReachResult): string => {
  switch (result.method) {
    case "node.reach.show":
      return fields([
        ["State", outcome(result)],
        ["Address", address(result.bind)],
        ["Revision", result.revision],
      ]);
    case "node.reach.preview":
      return previewText(result);
    case "node.reach.confirm":
      return fields([
        ["Applied", outcome(result.applied)],
        ["Address", address(result.bind)],
        ["Receipt", result.receiptId],
        ["Revision", result.revision],
      ]);
  }
};
