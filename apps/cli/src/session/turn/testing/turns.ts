import type { TurnAttachmentPolicyResult } from "@maiaos/sdk";

export const createdAt = "2026-08-10T08:00:00.000Z";
export const turn = {
  createdAt,
  id: "turn_01",
  input: { text: "Inspect the repository.", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "queued",
  updatedAt: createdAt,
} as const;

export const session = {
  createdAt,
  id: "session_01",
  latestTurnId: "turn_09",
  projectId: "project_01",
  revision: "6",
  schemaVersion: 4,
  state: "running",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

export const attachmentPolicy = (
  overrides: Partial<TurnAttachmentPolicyResult> = {},
): TurnAttachmentPolicyResult => ({
  accepted: true,
  maxBytes: 64,
  mediaTypes: ["image/png"],
  method: "turn.attachment.policy",
  sessionId: turn.sessionId,
  ...overrides,
});
