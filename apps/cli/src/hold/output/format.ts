import type {
  HoldListResult,
  HoldPlaceConfirmResult,
  HoldPlacePreviewResult,
  HoldReleaseConfirmResult,
  HoldReleasePreviewResult,
  HoldTarget,
} from "@maiaos/sdk";

import { formatRows } from "../../command-line/index.js";

export type HoldResult =
  | HoldListResult
  | HoldPlaceConfirmResult
  | HoldPlacePreviewResult
  | HoldReleaseConfirmResult
  | HoldReleasePreviewResult;

export type CliHoldResult = {
  readonly command: HoldResult["method"];
  readonly result: HoldResult;
};

export const isHoldResult = (result: {
  readonly command: string;
}): result is CliHoldResult => result.command.startsWith("hold.");

const cell = (value: string) =>
  Array.from(value, (character) => {
    const point = character.codePointAt(0) ?? 0;
    return point < 32 || (point >= 127 && point <= 159) ? " " : character;
  }).join("");

const targetList = (targets: readonly HoldTarget[]) =>
  targets.map((target) => `${target.kind}:${target.id}`).join(",");

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatHoldResult = ({ result }: CliHoldResult): string => {
  switch (result.method) {
    case "hold.list":
      return formatRows(
        result.items,
        (hold) =>
          `${hold.id}\t${hold.state}\t${hold.running}\t${targetList(hold.targets)}\t${cell(hold.reason)}`,
        {
          empty: "No holds.",
          headers: ["HOLD", "STATE", "RUNNING", "TARGETS", "REASON"],
        },
      );
    case "hold.place.preview":
      return `${result.holdId}\t${result.running}\t${targetList(result.targets)}\t${result.expiresAt}\n${result.sessions
        .map((session) => `session\t${session.sessionId}\t${session.state}\n`)
        .join("")}`;
    case "hold.place.confirm":
      return `${result.hold.id}\t${result.hold.state}\t${result.hold.running}\t${result.receipt.receiptId}\t${result.delivery}\n${result.stoppedSessionIds
        .map((sessionId) => `stopped\t${sessionId}\n`)
        .join("")}`;
    case "hold.release.preview":
      return `${result.holdId}\t${result.expectedRevision}\t${targetList(result.targets)}\t${result.expiresAt}\n`;
    case "hold.release.confirm":
      return `${result.hold.id}\t${result.hold.state}\t${result.hold.revision}\t${result.receipt.receiptId}\t${result.delivery}\n`;
  }
};
