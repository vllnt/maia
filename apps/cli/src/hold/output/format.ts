import type {
  HoldListResult,
  HoldPlaceConfirmResult,
  HoldPlacePreviewResult,
  HoldReleaseConfirmResult,
  HoldReleasePreviewResult,
  HoldTarget,
} from "@maiaos/sdk";

import {
  cell,
  formatRows,
  withNextPage,
} from "../../command-line/emit/index.js";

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

const targetList = (targets: readonly HoldTarget[]) =>
  targets.map((target) => `${target.kind}:${target.id}`).join(",");

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatHoldResult = ({ result }: CliHoldResult): string => {
  switch (result.method) {
    case "hold.list":
      return withNextPage(
        formatRows(
          result.items,
          (hold) =>
            `${hold.id}\t${hold.state}\t${hold.running}\t${targetList(hold.targets)}\t${cell(hold.reason)}`,
          {
            empty: "No holds.",
            headers: ["HOLD", "STATE", "RUNNING", "TARGETS", "REASON"],
          },
        ),
        result.nextCursor,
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
