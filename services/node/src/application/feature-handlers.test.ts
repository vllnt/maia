import assert from "node:assert/strict";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { test } from "vitest";

import { NODE_FEATURE_HANDLERS } from "./feature-handlers.js";

test("binds every registered feature handler to an authoritative Node executor", () => {
  assert.deepEqual(Object.keys(NODE_FEATURE_HANDLERS), [
    "agents",
    "approval",
    "connection",
    "container",
    "discovery",
    "events",
    "github",
    "goal",
    "interaction",
    "nodeStatus",
    "nodeUpdate",
    "pairing",
    "portLease",
    "presentation",
    "projectGuard",
    "projectMetadata",
    "projectWorkspace",
    "reach",
    "reference",
    "remoteNode",
    "routine",
    "run",
    "runLedger",
    "session",
    "skillsSync",
    "teamWorkspace",
    "terminal",
    "terminalLive",
    "turn",
    "voice",
    "webhooks",
  ]);
  assert.deepEqual(
    [
      ...new Set(MAIA_FEATURE_OPERATIONS.map(({ nodeHandler }) => nodeHandler)),
    ].toSorted(),
    Object.keys(NODE_FEATURE_HANDLERS),
  );
});
