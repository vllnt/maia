import assert from "node:assert/strict";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { test } from "vitest";

import {
  NODE_FEATURE_HANDLER_METHODS_ARE_EXACT,
  NODE_FEATURE_HANDLERS,
} from "./feature-handlers.js";

test("binds every registered feature handler to an authoritative Node executor", () => {
  assert.equal(NODE_FEATURE_HANDLER_METHODS_ARE_EXACT, true);
  assert.deepEqual(Object.keys(NODE_FEATURE_HANDLERS), [
    "approval",
    "connection",
    "container",
    "discovery",
    "interaction",
    "nodeStatus",
    "portLease",
    "presentation",
    "projectGuard",
    "projectMetadata",
    "projectWorkspace",
    "remoteNode",
    "run",
    "runLedger",
    "session",
    "terminal",
    "terminalLive",
    "turn",
    "voice",
  ]);
  assert.deepEqual(
    [
      ...new Set(MAIA_FEATURE_OPERATIONS.map(({ nodeHandler }) => nodeHandler)),
    ].toSorted(),
    Object.keys(NODE_FEATURE_HANDLERS),
  );
});
