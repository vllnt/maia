import type { HookBody } from "@maiaos/protocol";

/** The journal envelope fields a projection reads. */
export type SourceEvent = {
  readonly id: string;
  readonly kind: string;
  readonly node: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly subject: { readonly id: string; readonly type: string };
  readonly ts: string;
};

export type HookData = HookBody["event"]["data"];
type HookKind = HookBody["event"]["kind"];

/** A hook event before its context: the kind, its fields and where it belongs. */
export type HookDraft = {
  readonly data: HookData;
  /** The journal event ID, which is the delivery identity. */
  readonly eventId: string;
  readonly kind: HookKind;
  readonly node: string;
  readonly sessionId?: string;
  readonly ts: string;
};

const CLASS_CODE = /^[a-z][a-z0-9_.-]{0,63}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/u;

export const classOf = (value: unknown): string | undefined =>
  typeof value === "string" && CLASS_CODE.test(value) ? value : undefined;
export const idOf = (value: unknown): string | undefined =>
  typeof value === "string" && IDENTIFIER.test(value) ? value : undefined;

export type Spec = {
  readonly data: HookData;
  readonly kind: HookKind;
  readonly sessionId?: string;
};

export const draft = (event: SourceEvent, spec: Spec): HookDraft => ({
  data: spec.data,
  eventId: event.id,
  kind: spec.kind,
  node: event.node,
  ts: event.ts,
  ...(spec.sessionId === undefined ? {} : { sessionId: spec.sessionId }),
});

const ACTIVITY_KIND: ReadonlyMap<unknown, HookKind> = new Map([
  ["idle", "session.idle"],
  ["waiting_approval", "session.blocked"],
  ["working", "session.working"],
]);

/** One activity change: metadata fields leave, never the prompt snapshot. */
const fromActivity = (event: SourceEvent): HookDraft | undefined => {
  const { approvalId, to } = event.payload;
  const kind = ACTIVITY_KIND.get(to);
  if (kind === undefined) return undefined;
  const sessionId = event.subject.id;
  if (kind === "session.blocked") return blocked(event, approvalId, sessionId);
  return draft(event, {
    data: {},
    kind,
    sessionId,
  });
};

const blocked = (
  event: SourceEvent,
  approvalId: unknown,
  sessionId: unknown,
): HookDraft | undefined => {
  const approval = idOf(approvalId);
  const session = idOf(sessionId);
  return approval === undefined || session === undefined
    ? undefined
    : draft(event, {
        data: { approvalId: approval },
        kind: "session.blocked",
        sessionId: session,
      });
};

/** A pending approval blocks its Session even when the activity did not change. */
const fromApproval = (event: SourceEvent): HookDraft | undefined =>
  blocked(event, event.payload.approvalId, event.payload.sessionId);

const fromTurn = (event: SourceEvent): HookDraft | undefined => {
  const turnId = idOf(event.payload.turnId);
  const sessionId = event.subject.id;
  if (turnId === undefined) return undefined;
  if (event.kind === "turn.completed")
    return draft(event, {
      data: { turnId },
      kind: "session.turn.completed",
      sessionId,
    });
  const failureClass = classOf(event.payload.reason);
  return draft(event, {
    data: { turnId, ...(failureClass === undefined ? {} : { failureClass }) },
    kind: "session.turn.failed",
    sessionId,
  });
};

/** A real stop or archive command; the activity change to stopped also covers starts and recovery, so it stays silent. */
const ended = (event: SourceEvent, reason: "archived" | "stopped"): HookDraft =>
  draft(event, {
    data: { reason },
    kind: "session.ended",
    sessionId: event.subject.id,
  });

const fromRuntime = (event: SourceEvent): HookDraft | undefined => {
  const sessionId = event.subject.id;
  const started = (resumed: boolean) =>
    draft(event, { data: { resumed }, kind: "session.started", sessionId });
  switch (event.kind) {
    case "session.runtime.failed": {
      const failureClass = classOf(event.payload.reason);
      return draft(event, {
        data: failureClass === undefined ? {} : { failureClass },
        kind: "session.runtime.failed",
        sessionId,
      });
    }
    case "session.stopped":
      return ended(event, "stopped");
    case "session.archived":
      return ended(event, "archived");
    case "session.runtime.resumed":
      return started(true);
    case "session.runtime.started":
      return started(false);
    default:
      return undefined;
  }
};

const fromSession = (event: SourceEvent): HookDraft | undefined => {
  if (event.kind !== "session.created") return fromRuntime(event);
  const sessionId = event.subject.id;
  return typeof event.payload.adoptedFrom === "object" &&
    event.payload.adoptedFrom !== null
    ? draft(event, { data: {}, kind: "session.adopted", sessionId })
    : undefined;
};

const fromUpdate = (event: SourceEvent): HookDraft | undefined => {
  const { to, updateId } = event.payload;
  const id = idOf(updateId);
  return id === undefined || typeof to !== "string" || !VERSION.test(to)
    ? undefined
    : draft(event, { data: { to, updateId: id }, kind: "update.done" });
};

const fromRefusal = (event: SourceEvent): HookDraft | undefined => {
  const {
    droppedSinceLast,
    reasonClass: reason,
    scope: scopeCode,
  } = event.payload;
  const reasonClass = classOf(reason);
  const scope = classOf(scopeCode);
  const sessionId = idOf(event.payload.sessionId);
  return reasonClass === undefined || scope === undefined
    ? undefined
    : draft(event, {
        data: {
          reasonClass,
          scope,
          ...(typeof droppedSinceLast === "number" && droppedSinceLast >= 1
            ? { droppedSinceLast }
            : {}),
        },
        kind: "admission.refused",
        ...(sessionId === undefined ? {} : { sessionId }),
      });
};

const fromNode = (event: SourceEvent): HookDraft | undefined => {
  const { kind, payload } = event;
  switch (kind) {
    case "admission.refused":
      return fromRefusal(event);
    case "node.started":
      return payload.previousShutdown === "clean" ||
        payload.previousShutdown === "unclean"
        ? draft(event, {
            data: { previousShutdown: payload.previousShutdown },
            kind,
          })
        : undefined;
    default:
      return payload.reason === "stop"
        ? draft(event, {
            data: { reason: payload.reason },
            kind: "node.stopping",
          })
        : undefined;
  }
};

/**
 * Projects one journal event onto a hook event, or `undefined` when none
 * applies. Fields come from IDs and class codes and no payload text crosses,
 * so a prompt, a title or an error message cannot reach a receiver.
 */
export const projectHookEvent = (event: SourceEvent): HookDraft | undefined => {
  switch (event.kind) {
    case "session.activity.changed":
      return fromActivity(event);
    case "approval.requested":
      return fromApproval(event);
    case "turn.completed":
    case "turn.failed":
      return fromTurn(event);
    case "admission.refused":
    case "node.started":
    case "node.stopping":
      return fromNode(event);
    case "update.done":
      return fromUpdate(event);
    default:
      return event.kind.startsWith("session.") ? fromSession(event) : undefined;
  }
};

/** The journal kinds a webhook needs to read, hook-visible or not. */
export const SOURCE_KINDS: readonly string[] = [
  "admission.refused",
  "approval.requested",
  "approval.resolved",
  "drift.raised",
  "drift.settled",
  "inbox.must-read.posted",
  "interaction.answered",
  "interaction.cancelled",
  "interaction.created",
  "node.memory.changed",
  "node.started",
  "node.stopping",
  "secret.requested",
  "session.activity.changed",
  "session.archived",
  "session.created",
  "session.runtime.failed",
  "session.runtime.resumed",
  "session.runtime.started",
  "session.stopped",
  "turn.completed",
  "turn.failed",
  "update.done",
];
