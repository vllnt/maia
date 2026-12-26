export const createdAt = "2026-08-10T08:00:00.000Z";
export const session = {
  createdAt,
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;
export const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt,
  eventCursor: "8",
  method: "session.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: session.id, type: "session" },
  updatedAt: createdAt,
} as const;

export const definitionRef = {
  contentDigest: `sha256:${"a".repeat(64)}`,
  key: "ordinary-assistant",
  version: "v1.2",
};
