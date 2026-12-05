import assert from "node:assert/strict";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { test } from "vitest";

import { NODE_FEATURE_HANDLERS } from "./feature-handlers.js";

test("binds every registered feature handler to an authoritative Node executor", () => {
  assert.deepEqual(Object.keys(NODE_FEATURE_HANDLERS), [
    "agents",
    "approval",
    "board",
    "browser",
    "connection",
    "container",
    "discovery",
    "events",
    "execution",
    "github",
    "goal",
    "harness",
    "hold",
    "inbox",
    "integrationAuthorization",
    "interaction",
    "invocationContext",
    "monitor",
    "nodeStatus",
    "nodeUpdate",
    "pairing",
    "portLease",
    "presentation",
    "principal",
    "projectDiscovery",
    "projectGuard",
    "projectInstructions",
    "projectKnowledge",
    "projectMetadata",
    "projectPage",
    "projectWorkspace",
    "provider",
    "reach",
    "reference",
    "remoteNode",
    "routine",
    "run",
    "runLedger",
    "secret",
    "session",
    "sessionAgentPermission",
    "sessionCommand",
    "sessionMailbox",
    "sessionSpawnCaps",
    "sessionSupervision",
    "sessionTools",
    "skillsSync",
    "sourceControl",
    "teamWorkspace",
    "terminal",
    "terminalLive",
    "terminalUnavailable",
    "turn",
    "voice",
    "webhooks",
    "workspaceCodeHost",
    "workspaceGit",
  ]);
  assert.deepEqual(
    [
      ...new Set(MAIA_FEATURE_OPERATIONS.map(({ nodeHandler }) => nodeHandler)),
    ].toSorted(),
    Object.keys(NODE_FEATURE_HANDLERS),
  );
});
