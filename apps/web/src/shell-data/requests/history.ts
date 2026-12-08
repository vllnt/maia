import type { ApprovalShowResult } from "@maiaos/sdk";

import type { ConversationMessage, SettledApproval } from "../../preview-shell";
import { VIEWER_ID } from "../../preview-shell/people";

/** One approval record as `approval.list` returns it. */
export type ApprovalRecord = ApprovalShowResult["approval"];

/** The actor the Node names for an expiry or a stop. */
const NODE_ACTOR = "node";

const OUTCOMES: Readonly<
  Record<
    Exclude<ApprovalRecord["status"], "pending">,
    SettledApproval["outcome"]
  >
> = {
  answered: "answered",
  approved: "approved",
  cancelled: "cancelled",
  denied: "declined",
  expired: "expired",
};

/** Who decided, in words: the signed-in person is "You", the Node's own expiry or stop "the Node". */
export const deciderOf = (actorId: string, viewerId = VIEWER_ID): string => {
  if (actorId === viewerId) return "You";
  return actorId === NODE_ACTOR ? "the Node" : actorId;
};

/**
 * A settled approval as the transcript keeps it: how it ended, who decided,
 * when, and the feedback a decline carried; none while pending.
 */
export const settledOf = (
  approval: ApprovalRecord,
  viewerId = VIEWER_ID,
): SettledApproval | undefined => {
  const { expiresAt, resolution, status, summary } = approval;
  if (status === "pending") return undefined;
  const reason = status === "denied" ? resolution?.reason?.trim() : undefined;
  return {
    at: resolution?.resolvedAt ?? expiresAt,
    by: deciderOf(resolution?.actorId ?? NODE_ACTOR, viewerId),
    outcome: OUTCOMES[status],
    ...(reason === undefined || reason === "" ? {} : { reason }),
    summary,
  };
};

const turnOfMessage = (message: ConversationMessage): string | undefined =>
  message.kind === "assistant" || message.kind === "person"
    ? message.turnId
    : undefined;

/** Where a settled approval goes: after the last message of its turn, else after the transcript, before the Session's children. */
const placeOf = (
  messages: readonly ConversationMessage[],
  turnId: string,
): number => {
  const index = messages.findLastIndex(
    (message) => turnOfMessage(message) === turnId,
  );
  if (index !== -1) return index + 1;
  const children = messages.findIndex(({ kind }) => kind === "child-session");
  return children === -1 ? messages.length : children;
};

type Placed = {
  readonly approval: ApprovalRecord;
  /** The index of the message it goes before; the transcript's length puts it last. */
  readonly at: number;
  readonly shown: SettledApproval;
};

const rowOf = ({ approval, shown }: Placed): ConversationMessage => ({
  approval: shown,
  id: `approval-${approval.approvalId}`,
  kind: "approval",
});

/**
 * The transcript with each settled approval of the Session in it, oldest
 * first, after the last message of the turn that asked; one whose turn the
 * transcript does not hold goes after the transcript, before the Session's
 * children. Pending ones stay out: the
 * turn's card asks them.
 */
export const withSettled = (
  messages: readonly ConversationMessage[],
  approvals: readonly ApprovalRecord[] = [],
): readonly ConversationMessage[] => {
  const placed = approvals
    .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt))
    .flatMap((approval): readonly Placed[] => {
      const shown = settledOf(approval);
      return shown === undefined
        ? []
        : [{ approval, at: placeOf(messages, approval.turnId), shown }];
    });
  if (placed.length === 0) return messages;
  const before = (index: number) =>
    placed.filter(({ at }) => at === index).map(rowOf);
  return [
    ...messages.flatMap((message, index) => [...before(index), message]),
    ...before(messages.length),
  ];
};
