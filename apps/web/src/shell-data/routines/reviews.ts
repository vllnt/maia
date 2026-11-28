import type { RoutinePauseResult, RoutineResumeResult } from "@maiaos/sdk";

import type { Review } from "../../preview-shell/skills";

import type { RoutineConfirmed, RoutinePreview } from "./commands";

const CONFIRM_LAST = "Nothing changes until you confirm.";

/** What a person confirms for a Routine, in the Node's preview's words. */
export const routineReview = (preview: RoutinePreview): Review =>
  preview.method === "routine.disable.preview"
    ? {
        confirm: "Disable for good",
        description: `"${preview.name}" stops firing for good. This cannot be undone: the Node never turns a disabled Routine on again; pause it instead to stop it for now. ${CONFIRM_LAST}`,
        title: `Disable ${preview.name}?`,
      }
    : {
        confirm: "Run now",
        description: `"${preview.name}" fires once now and starts a Session, at revision ${preview.expectedRevision}. ${CONFIRM_LAST}`,
        title: `Run ${preview.name} now?`,
      };

const again = (delivery: "duplicate" | "new", words: string) =>
  delivery === "duplicate" ? `Already done: ${words}` : words;

/** The Node's receipt for a confirmed disable or run, in words. */
export const routineReceipt = (result: RoutineConfirmed): string =>
  result.method === "routine.disable.confirm"
    ? again(
        result.delivery,
        `${result.routine.name} is disabled. Receipt ${result.receipt.receiptId}.`,
      )
    : again(
        result.delivery,
        `Run ${result.fire.id} is starting. Receipt ${result.receipt.receiptId}.`,
      );

/** The Node's receipt for a pause or a resume, in words. */
export const toggleReceipt = (
  result: Pick<RoutinePauseResult | RoutineResumeResult, "delivery"> & {
    readonly receipt: Pick<RoutinePauseResult["receipt"], "receiptId">;
    readonly routine: Pick<RoutinePauseResult["routine"], "name" | "state">;
  },
): string =>
  again(
    result.delivery,
    `${result.routine.name} is ${result.routine.state === "paused" ? "paused" : "active"}. Receipt ${result.receipt.receiptId}.`,
  );
