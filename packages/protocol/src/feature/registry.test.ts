import assert from "node:assert/strict";

import { test } from "vitest";

import { PORTFOLIO_FEATURE } from "../container/portfolio-feature.js";
import { LOCAL_NODE_REQUEST_METHODS } from "../local-node/methods.js";
import {
  VOICE_ORCHESTRATOR_ASK_AUTHORITY,
  VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
} from "../voice/policy.js";

import {
  isMaiaFeatureNodeHandlerMethod,
  MAIA_FEATURE_OPERATIONS,
  MAIA_FEATURE_REGISTRY,
  MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
  VOICE_FEATURE,
  VOICE_FEATURE_SCHEMA_VERSION,
} from "./registry.js";

const operation = (
  method: (typeof MAIA_FEATURE_OPERATIONS)[number]["method"],
) => {
  const found = MAIA_FEATURE_OPERATIONS.find(
    (candidate) => candidate.method === method,
  );
  assert.notEqual(found, undefined);
  return found;
};

test("registers the proven voice slice as static compile-time metadata", () => {
  assert.equal(
    MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
    "maia.feature-registry/v1",
  );
  assert.equal(VOICE_FEATURE_SCHEMA_VERSION, "maia.feature/voice/v1");
  assert.deepEqual(MAIA_FEATURE_REGISTRY, [VOICE_FEATURE, PORTFOLIO_FEATURE]);
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.map((entry) => entry.method),
    [
      "voice.orchestrator.context.show",
      "voice.orchestrator.tool.call",
      "voice.pi.relay.preview",
      "voice.pi.relay",
      "voice.pi.relay.reconcile",
      "voice.managed-turn.preview",
      "voice.managed-turn.confirm",
      "container.list",
      "container.show",
      "session.list",
      "session.show",
    ],
  );
  assert.equal(new Set(MAIA_FEATURE_REGISTRY.map(({ id }) => id)).size, 2);
  assert.equal(
    new Set(MAIA_FEATURE_OPERATIONS.map(({ method }) => method)).size,
    MAIA_FEATURE_OPERATIONS.length,
  );
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(({ method }) =>
      LOCAL_NODE_REQUEST_METHODS.includes(method),
    ),
    true,
  );
});

test("keeps optional projections explicit and fail-closed", () => {
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(
      ({ policy, projections }) =>
        !policy.releaseQualified &&
        !projections.agent &&
        (projections.cli === false || projections.cli.startsWith("maia ")) &&
        (projections.desktop === "reviewed-renderer-local-node" ||
          !projections.desktop) &&
        !projections.mobile,
    ),
    true,
  );
  const voiceExposures = MAIA_FEATURE_OPERATIONS.flatMap((entry) =>
    entry.projections.voice === false
      ? []
      : [{ method: entry.method, projection: entry.projections.voice }],
  );
  assert.deepEqual(voiceExposures, [
    {
      method: "voice.orchestrator.tool.call",
      projection: {
        bindings: VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
        tool: "maia",
      },
    },
  ]);
  assert.deepEqual(
    voiceExposures[0]?.projection.bindings.map(([action]) => action),
    ["ask", "status"],
  );
});

test("binds the consequential relay to confirmation and receipt recovery", () => {
  const apply = operation(VOICE_ORCHESTRATOR_ASK_AUTHORITY.applyMethod);
  const reconcile = operation(VOICE_ORCHESTRATOR_ASK_AUTHORITY.reconcileMethod);
  assert.deepEqual(apply?.policy, {
    confirmation: VOICE_ORCHESTRATOR_ASK_AUTHORITY.confirmation,
    effectClass: VOICE_ORCHESTRATOR_ASK_AUTHORITY.effectClass,
    idempotency: "command-id",
    receipt: "required",
    releaseQualified: false,
    revisionGuard: true,
    risk: "consequential",
  });
  assert.equal(reconcile?.policy.risk, "read");
  assert.equal(reconcile?.policy.receipt, "reconciles");
  assert.deepEqual(apply?.primitives, ["confirmation", "message", "receipt"]);
});

test("derives Node handler membership without reflective dispatch", () => {
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(({ method, nodeHandler }) =>
      isMaiaFeatureNodeHandlerMethod(nodeHandler, method),
    ),
    true,
  );
  assert.equal(isMaiaFeatureNodeHandlerMethod("voice", "node.status"), false);
});

test("registers only reviewed versioned inputs and no ambient automation", () => {
  assert.deepEqual(VOICE_FEATURE.contributions.routines, []);
  assert.deepEqual(VOICE_FEATURE.contributions.schedules, []);
  assert.deepEqual(VOICE_FEATURE.contributions.rules, [
    {
      id: "voice-orchestrator-system-prompt",
      schemaVersion: "maia.voice-orchestrator-system/v1",
      sha256:
        "sha256:e7ae2883a60e68d88d5533238f87f96bc5b9a4f1f576878039aa49323c78cad5",
      source: "packages/protocol/src/voice/orchestrator-system-prompt.ts",
    },
  ]);
  assert.deepEqual(
    VOICE_FEATURE.contributions.skills.map(({ id, schemaVersion }) => ({
      id,
      schemaVersion,
    })),
    [{ id: "maia-orchestration", schemaVersion: "maia.skill/v1" }],
  );
});
