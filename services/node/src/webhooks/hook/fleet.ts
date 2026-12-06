import { GOAL_DRIFT_KINDS, GOAL_DRIFT_RULES } from "@maiaos/protocol";

import {
  classOf,
  draft,
  type HookData,
  type HookDraft,
  idOf,
  type SourceEvent,
} from "./project.js";

type ApprovalKind = NonNullable<HookData["approvalKind"]>;

const APPROVAL_KINDS = [
  "command",
  "file_change",
  "question",
  "tool",
] as const satisfies readonly ApprovalKind[];

const approvalKindOf = (value: unknown): ApprovalKind | undefined =>
  APPROVAL_KINDS.find((kind) => kind === value);

const fromApproval = (event: SourceEvent): HookDraft | undefined => {
  const { approvalId, kind, sessionId, status } = event.payload;
  const id = idOf(approvalId);
  const approvalKind = approvalKindOf(kind);
  if (id === undefined || approvalKind === undefined) return undefined;
  const session = idOf(sessionId);
  const sessionField = session === undefined ? {} : { sessionId: session };
  if (event.kind === "approval.requested")
    return draft(event, {
      data: { approvalId: id, approvalKind },
      kind: "approval.requested",
      ...sessionField,
    });
  const to = classOf(status);
  return to === undefined
    ? undefined
    : draft(event, {
        data: { approvalId: id, approvalKind, to },
        kind: "approval.resolved",
        ...sessionField,
      });
};

/** A question that waits for a person is an inbox item; its answer or cancel settles it. */
const fromInteraction = (event: SourceEvent): HookDraft | undefined => {
  const { interactionId, lifecycleStatus, sessionId } = event.payload;
  const itemId = idOf(interactionId);
  if (itemId === undefined) return undefined;
  const session = idOf(sessionId);
  const sessionField = session === undefined ? {} : { sessionId: session };
  if (event.kind === "interaction.created")
    return draft(event, {
      data: { itemId, itemKind: "question" },
      kind: "inbox.item.created",
      ...sessionField,
    });
  const to = classOf(lifecycleStatus);
  return to === undefined
    ? undefined
    : draft(event, {
        data: { itemId, itemKind: "question", to },
        kind: "inbox.item.settled",
        ...sessionField,
      });
};

/**
 * A Session asked for a secret by name, or posted a must-read text: an inbox
 * item waits for a person. The hook names the item and its kind, so a
 * receiver reads it with `inbox.show`; the secret's name, any value, the
 * title and the text stay on the Node.
 */
const fromPostedItem = (
  event: SourceEvent,
  itemKind: "must_read" | "secret_request",
): HookDraft | undefined => {
  const itemId = idOf(event.payload.itemId);
  if (itemId === undefined) return undefined;
  const session = idOf(event.payload.sessionId);
  return draft(event, {
    data: { itemId, itemKind },
    kind: "inbox.item.created",
    ...(session === undefined ? {} : { sessionId: session }),
  });
};

/** The host's memory level crossed a threshold: the Node's health as a level, never a measurement. */
const fromMemory = (event: SourceEvent): HookDraft | undefined => {
  const to = classOf(event.payload.level);
  return to === undefined
    ? undefined
    : draft(event, {
        data: { scope: "memory", to },
        kind: "node.health.changed",
      });
};

/** A goal-drift state raised or settled (D-353): the Session, the state and the rule, nothing more. */
const fromDrift = (
  event: SourceEvent,
  kind: "drift.raised" | "drift.settled",
): HookDraft | undefined => {
  const driftKind = GOAL_DRIFT_KINDS.find(
    (each) => each === event.payload.kind,
  );
  const driftRule = GOAL_DRIFT_RULES.find(
    (each) => each === event.payload.rule,
  );
  const sessionId = idOf(event.payload.sessionId);
  return sessionId === undefined ||
    driftKind === undefined ||
    driftRule === undefined
    ? undefined
    : draft(event, { data: { driftKind, driftRule }, kind, sessionId });
};

/**
 * Projects an approval, an interaction, a secret request, a goal-drift state
 * or a Node health change onto its hook event. A journal event feeds one hook kind per
 * webhook, so the engine tries this projection before `projectHookEvent`,
 * whose `session.blocked` an approval request also feeds. Fields are IDs and
 * class codes: no summary, question, answer text or secret name crosses.
 */
export const projectFleetHookEvent = (
  event: SourceEvent,
): HookDraft | undefined => {
  switch (event.kind) {
    case "approval.requested":
    case "approval.resolved":
      return fromApproval(event);
    case "drift.raised":
    case "drift.settled":
      return fromDrift(event, event.kind);
    case "interaction.answered":
    case "interaction.cancelled":
    case "interaction.created":
      return fromInteraction(event);
    case "node.memory.changed":
      return fromMemory(event);
    case "inbox.must-read.posted":
      return fromPostedItem(event, "must_read");
    case "secret.requested":
      return fromPostedItem(event, "secret_request");
    default:
      return undefined;
  }
};
