import assert from "node:assert/strict";
import test from "node:test";

import { voiceAuthorityMatchesWorkspaceScope } from "./voice-session-scope.ts";

const authority = {
  contextRevision: "7",
  workspaceId: "workspace_01",
  workspaceRevision: "5",
};
const scope = {
  context: { contextRevision: "7" },
  workspace: { id: "workspace_01", revision: "5" },
};

void test("voice authority must match every current Workspace fence", () => {
  assert.equal(voiceAuthorityMatchesWorkspaceScope(authority, scope), true);
  assert.equal(
    voiceAuthorityMatchesWorkspaceScope(
      { ...authority, contextRevision: "8" },
      scope,
    ),
    false,
  );
  assert.equal(
    voiceAuthorityMatchesWorkspaceScope(
      { ...authority, workspaceRevision: "6" },
      scope,
    ),
    false,
  );
  assert.equal(
    voiceAuthorityMatchesWorkspaceScope(
      { ...authority, workspaceId: "workspace_02" },
      scope,
    ),
    false,
  );
});
