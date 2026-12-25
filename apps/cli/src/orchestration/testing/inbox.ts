import type { OrchestrationInboxCheckResult } from "@maiaos/sdk";

export const recordedAt = "2026-08-11T20:00:00.000Z";
export const digest = "0".repeat(64);

export const mailbox = {
  contentBytes: "42",
  createdAt: recordedAt,
  deliveryCount: "3",
  headSequence: "3",
  id: "mailbox_dispatch",
  owner: { id: "dispatch_01", kind: "dispatch" as const },
  revision: "1",
  runId: "run_01",
  schemaVersion: "maia.orchestration/v1" as const,
  updatedAt: recordedAt,
};

export const messageBase = {
  body: "Dispatch work",
  createdAt: recordedAt,
  digest,
  id: "message_01",
  recipient: { id: "dispatch_01", kind: "dispatch" as const },
  runId: "run_01",
  schemaVersion: "maia.orchestration-message/v1" as const,
  sender: {
    actorId: "actor_local_user" as const,
    kind: "run-coordinator" as const,
    runId: "run_01",
  },
  subject: "Work",
};

type Delivery = OrchestrationInboxCheckResult["items"][number];

const deliveryMessage = (
  type: Delivery["message"]["type"],
  shared: typeof messageBase,
  id: string,
): Delivery["message"] => {
  switch (type) {
    case "dispatch":
      return { ...shared, recipient: { id, kind: "dispatch" }, type };
    case "dispatch-settled":
      return { ...shared, recipient: { id, kind: "run" }, type };
    case "question":
      return {
        ...shared,
        questionId: "question_01",
        recipient: { id, kind: "run" },
        type,
      };
    case "reply":
      return {
        ...shared,
        questionId: "question_01",
        recipient: { id, kind: "dispatch" },
        type,
      };
  }
};

type DeliveryExtras = {
  readonly body?: string;
  readonly mailboxId?: string;
  readonly recipientId?: string;
  readonly recipientKind?: "dispatch" | "run";
  readonly sequence?: string;
  readonly subject?: string;
};

export const pendingDelivery = (
  id: string,
  type: Delivery["message"]["type"],
  extras: DeliveryExtras = {},
): Delivery => {
  const mailboxId = extras.mailboxId ?? mailbox.id;
  const recipient = {
    id: extras.recipientId ?? mailbox.owner.id,
    kind: extras.recipientKind ?? "dispatch",
  } as const;
  const shared = {
    ...messageBase,
    body: extras.body ?? messageBase.body,
    id: `message_${id}`,
    subject: extras.subject ?? messageBase.subject,
  };
  const message = deliveryMessage(type, shared, recipient.id);
  return {
    attemptCount: 1,
    createdAt: recordedAt,
    firstDeliveredAt: recordedAt,
    id,
    lastDeliveredAt: recordedAt,
    mailboxId,
    message,
    sequence: extras.sequence ?? "1",
    state: "pending",
  };
};

export const inboxCheckArguments = [
  "--json",
  "run",
  "inbox",
  "check",
  "--run",
  "run_01",
  "--owner",
  "dispatch",
  "--owner-id",
  "dispatch_01",
  "--coordinator-epoch",
  "1",
] as const;

export const inboxAckArguments = [
  "--json",
  "run",
  "inbox",
  "ack",
  "delivery_01",
  "--run",
  "run_01",
  "--owner",
  "dispatch",
  "--owner-id",
  "dispatch_01",
  "--expected-mailbox-revision",
  "1",
  "--coordinator-epoch",
  "1",
] as const;
