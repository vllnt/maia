import type {
  Approval,
  ApprovalRespondResult,
  InboxItem,
  Session,
} from "@maiaos/sdk";

import { makeSession } from "../../../testing/fixture-node.js";
import type { Reply } from "../../../testing/scripted-transport.js";

/** The time of the first fixture request. Each later one comes a minute after the one before it. */
export const ASKED = "2026-11-23T10:00:00.000Z";
/** When the fixture requests expire. */
export const EXPIRES = "2026-11-23T11:00:00.000Z";
/** When a person decided one. */
export const DECIDED = "2026-11-23T10:04:00.000Z";

/** The Session that asked the fixture requests. */
export const SESSION_ID = "session_inbox_one";

const hex = (value: number): string => value.toString(16).padStart(32, "0");

/** The identifier of the approval numbered `value`. */
export const approvalId = (value: number): string => `approval_${hex(value)}`;

/** The digest of the request numbered `value`. */
export const digestOf = (value: number): string =>
  `sha256:${hex(value).repeat(2)}`;

/** The minute offset of the request numbered `value`, so a higher number is newer. */
const askedAt = (value: number): string =>
  `2026-11-23T10:${String(value).padStart(2, "0")}:00.000Z`;

/** A request a worker waits on: a command, until a field says otherwise. */
export const makeApproval = (
  value: number,
  fields: Partial<Approval> = {},
): Approval => ({
  approvalId: approvalId(value),
  createdAt: askedAt(value),
  executor: "claude-code",
  expiresAt: EXPIRES,
  forSessionOffered: true,
  kind: "command",
  requestDigest: digestOf(value),
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: SESSION_ID,
  status: "pending",
  summary: `pnpm test --filter package-${String(value)}`,
  turnId: "turn_inbox_one",
  workspaceId: "workspace_inbox_one",
  ...fields,
});

/** A question with two options. */
export const makeQuestion = (
  value: number,
  fields: Partial<Approval> = {},
): Approval =>
  makeApproval(value, {
    forSessionOffered: false,
    kind: "question",
    options: [
      { label: "Use the staging database", optionId: "staging" },
      { label: "Use the local database", optionId: "local" },
    ],
    summary: "Which database should the migration run on?",
    ...fields,
  });

/** The request once a person decided it, as the Node records it. An answer carries its text. */
export const decided = (
  approval: Approval,
  status: Exclude<Approval["status"], "pending">,
  resolution: Partial<NonNullable<Approval["resolution"]>> = {},
): Approval => ({
  ...approval,
  resolution: {
    actorId: "actor_person",
    ...(status === "answered" ? { answer: "Use the local database" } : {}),
    resolvedAt: DECIDED,
    ...resolution,
  },
  revision: "2",
  status,
});

/** What `approval.list` answers with these requests. */
export const listReply = (items: readonly Approval[]): Reply => ({
  result: { items, method: "approval.list" },
});

/** What `approval.show` answers with a request. */
export const showReply = (approval: Approval): Reply => ({
  result: { approval, method: "approval.show" },
});

/** What `approval.respond` answers when a person decided `approval` under `commandId`. */
export const respondResult = (
  approval: Approval,
  commandId: string,
): ApprovalRespondResult => ({
  approval,
  commandId,
  delivery: "new",
  method: "approval.respond",
  receipt: {
    actorId: approval.resolution?.actorId ?? "actor_person",
    aggregateRevision: approval.revision,
    commandId,
    createdAt: DECIDED,
    eventCursor: "1",
    method: "approval.respond",
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: approval.approvalId, type: "approval" },
    updatedAt: DECIDED,
  },
});

/** The Session that asked, with the title a person gave it. */
export const askingSession = (fields: Partial<Session> = {}): Session => ({
  ...makeSession(),
  id: SESSION_ID,
  title: "Fix the flaky test",
  ...fields,
});

/** What `session.show` answers with a Session. */
export const sessionReply = (session: Session): Reply => ({
  result: { method: "session.show", session },
});

/** A text the Session posted for its person (MUSTREAD-1), open, posted at the minute `value` like a request. */
export const makeMustRead = (
  value: number,
  fields: Partial<InboxItem> = {},
): InboxItem => ({
  createdAt: askedAt(value),
  itemId: `inbox_${hex(value)}`,
  kind: "must_read",
  principalId: "actor_local_user",
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: SESSION_ID,
  state: "open",
  title: `Draft ${String(value)}: release notes`,
  updatedAt: askedAt(value),
  ...fields,
});

/** What `inbox.list` answers with these items. */
export const inboxReply = (items: readonly InboxItem[]): Reply => ({
  result: { items, method: "inbox.list" },
});
