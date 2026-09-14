import { describe, expect, it } from "vitest";

import { agentPermissionPreflightSchema } from "./permission-preflight.js";

const denied = {
  definitionRef: {
    contentDigest: `sha256:${"a".repeat(64)}`,
    key: "reader",
    version: "1",
  },
  grantedOperationIds: [],
  reason: "explicit_agent_grant_unavailable",
  schemaVersion: "maia.agent-permission-preflight/v1",
  sessionId: "session_1",
  sessionRevision: "2",
  status: "denied",
  workspaceId: "workspace_1",
  workspaceRevision: "3",
};

describe("Agent permission preflight denial contract", () => {
  it("preserves exact scope without granting any operation", () => {
    expect(agentPermissionPreflightSchema.parse(denied)).toEqual(denied);
  });
  it.each([
    { grantedOperationIds: ["session.show"] },
    { status: "allowed" },
    { actorId: "actor_local_user" },
    { grant: {} },
    { sessionRevision: "latest" },
    { workspaceRevision: "-1" },
    { sessionId: "" },
    { schemaVersion: "maia.agent-permission-preflight/v2" },
    { definitionRef: { ...denied.definitionRef, version: "" } },
    { definitionRef: { ...denied.definitionRef, permissions: [] } },
    { definitionRef: { ...denied.definitionRef, contentDigest: "latest" } },
  ])("rejects unsupported authority or invalid scope: %j", (patch) => {
    expect(
      agentPermissionPreflightSchema.safeParse({ ...denied, ...patch }).success,
    ).toBe(false);
  });
});
