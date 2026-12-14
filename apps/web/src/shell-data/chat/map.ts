import type {
  SessionDiffResult,
  SessionForkConfirmResult,
  SessionForkPreviewResult,
  SessionSwitchPreviewResult,
} from "@maiaos/sdk";

import type { SwitchTarget } from "../../preview-shell";
import type {
  ForkState,
  ForkView,
  PlacementRefusal,
} from "../../preview-shell/chat-tools";
import type { Placement } from "../machines";

/** The Node's fork preview, which a confirmation repeats under its own command id. */
export type ForkPreview = SessionForkPreviewResult;

/** The Node's switch preview, confirmed the same way. */
export type SwitchPreview = SessionSwitchPreviewResult;

/** The Node's answer to a confirmed fork: the new Session under its receipt. */
export type ForkResult = SessionForkConfirmResult;

/** The paths a Session changed, as file links name them: a renamed file under its new path. */
export const changedPathsOf = (diff: Pick<SessionDiffResult, "files">) =>
  diff.files.map(({ path }) => path);

/** What the confirmation shows of a preview: the turn it stops at, how it reruns it, the checkpoint and the proof's expiry. */
export const forkViewOf = (preview: ForkPreview): ForkView => ({
  ...(preview.checkpoint === undefined
    ? {}
    : { checkpoint: preview.checkpoint }),
  ...(preview.rerun === undefined
    ? {}
    : { rerun: preview.rerun.text === undefined ? "retry" : "edit" }),
  sessionId: preview.sessionId,
  turnId: preview.turnId,
  validUntil: preview.validUntil,
});

/** What the confirmation shows of a switch preview: where it goes and the proof's expiry. */
export const switchViewOf = (
  preview: SwitchPreview,
  target: SwitchTarget,
): ForkView => ({
  sessionId: preview.sessionId,
  target,
  validUntil: preview.validUntil,
});

type PlacementFigures = Pick<
  Placement,
  "capacity" | "executor" | "login" | "ready" | "reason"
>;

/** The plain words for a placement that says not ready, from its figures alone. */
const placementWordsOf = ({
  capacity,
  executor,
  login,
}: PlacementFigures): string => {
  if (!executor.registered) return "This machine does not run that executor.";
  if (capacity.activeSessions >= capacity.maximumActiveSessions)
    return `This machine already runs ${String(capacity.maximumActiveSessions)} Sessions, its limit.`;
  if (executor.accounts === 0 || login === "signed-out")
    return "No account of that executor has signed in on this machine.";
  return "This machine cannot start a Session with that executor now.";
};

/**
 * What a new Session would meet, from `session.placement.show`: none while
 * the Node has room, else plain words from the figures and the Node's own
 * sentence as it came. The words never come from the sentence.
 */
export const placementRefusalOf = (
  placement: PlacementFigures,
): PlacementRefusal | undefined => {
  if (placement.ready) return undefined;
  return {
    ...(placement.reason === undefined ? {} : { reason: placement.reason }),
    text: placementWordsOf(placement),
  };
};

/** The fork as the dialog shows it once the Node confirmed: the new Session and its receipt. */
export const forkedOf = (
  result: {
    readonly receipt: Pick<ForkResult["receipt"], "receiptId">;
    readonly session: Pick<ForkResult["session"], "id">;
  },
  target?: SwitchTarget,
): ForkState => ({
  receiptId: result.receipt.receiptId,
  sessionId: result.session.id,
  status: "forked",
  ...(target === undefined ? {} : { target }),
});
