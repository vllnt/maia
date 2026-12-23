export const at = "2026-11-23T10:00:00.000Z";
export const later = "2026-11-23T10:05:00.000Z";
export const person = { id: "actor_local_user", kind: "person" } as const;
export const token = "c".repeat(43);
export const task = {
  createdAt: at,
  id: "task_01",
  labels: [{ key: "area", value: "auth" }],
  ownedBy: "board",
  path: "dev",
  priority: "normal",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state: "ready",
  text: "Fix the login.\nDetails follow.",
  title: "Fix the login.",
  updatedAt: at,
  workspaceId: "workspace_01",
} as const;
export const claim = {
  binding: "lease",
  claimant: {
    agent: "reviewer",
    kind: "session",
    sessionId: "session_01",
    via: person,
  },
  claimedAt: at,
  leaseExpiresAt: later,
} as const;
export const claimed = {
  ...task,
  claim,
  revision: "2",
  state: "claimed",
} as const;

export const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;
