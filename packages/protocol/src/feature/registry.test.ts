import assert from "node:assert/strict";

import { test } from "vitest";

import { PORTFOLIO_FEATURE } from "../container/index.js";
import { LOCAL_NODE_REQUEST_METHODS } from "../local-node/index.js";
import {
  VOICE_ORCHESTRATOR_ASK_AUTHORITY,
  VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
} from "../voice/index.js";

import type {
  MaiaFeatureDescriptor,
  MaiaFeatureOperationDescriptor,
} from "./descriptor/index.js";
import {
  isMaiaFeatureNodeHandlerMethod,
  MAIA_FEATURE_OPERATIONS,
  MAIA_FEATURE_REGISTRY,
  MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
  VOICE_FEATURE,
  VOICE_FEATURE_SCHEMA_VERSION,
} from "./registry.js";

/** The CLI-first Desktop features, without voice, portfolio and remote Nodes. */
const desktopFeatures: readonly MaiaFeatureDescriptor[] =
  MAIA_FEATURE_REGISTRY.filter(({ id }) =>
    [
      "approval",
      "connection",
      "discovery",
      "interaction",
      "presentation",
      "project-workspace",
      "receipt",
      "run",
      "session",
      "terminal",
    ].includes(id),
  );
/** Their Desktop operations; coordinator reads such as `connection.show` stay off Desktop. */
const desktopOperations: readonly MaiaFeatureOperationDescriptor[] =
  desktopFeatures
    .flatMap((feature) => feature.operations)
    .filter(({ projections }) => projections.desktop !== false);

const operation = (
  method: (typeof MAIA_FEATURE_OPERATIONS)[number]["method"],
) => {
  const found = MAIA_FEATURE_OPERATIONS.find(
    (candidate) => candidate.method === method,
  );
  assert.notEqual(found, undefined);
  return found;
};

test("registers the reviewed feature slices as static compile-time metadata", () => {
  assert.equal(
    MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
    "maia.feature-registry/v1",
  );
  assert.equal(VOICE_FEATURE_SCHEMA_VERSION, "maia.feature/voice/v1");
  assert.deepEqual(
    MAIA_FEATURE_REGISTRY.map(({ id }) => id),
    [
      "voice",
      "portfolio",
      "session",
      "receipt",
      "project-workspace",
      "connection",
      "interaction",
      "approval",
      "run",
      "presentation",
      "terminal",
      "discovery",
      "remote-node",
      "node-status",
      "project-guard",
      "port-lease",
      "run-ledger",
      "reference",
      "events",
      "team-workspace",
      "agents",
      "routine",
      "webhooks",
      "reach",
      "pairing",
      "github",
      "goal",
      "node-update",
      "skills-sync",
    ],
  );
  assert.equal(MAIA_FEATURE_REGISTRY[0], VOICE_FEATURE);
  assert.equal(MAIA_FEATURE_REGISTRY[1], PORTFOLIO_FEATURE);
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.map((entry) => entry.method),
    MAIA_FEATURE_REGISTRY.flatMap(({ operations }) =>
      operations.map(({ method }) => method),
    ),
  );
  assert.equal(MAIA_FEATURE_OPERATIONS.length, 162);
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
  assert.equal(
    MAIA_FEATURE_REGISTRY.every(
      ({ id, schemaVersion }) => schemaVersion === `maia.feature/${id}/v1`,
    ),
    true,
  );
});

test("requires native confirmation exactly for consequential and destructive risks", () => {
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(({ policy }) =>
      policy.risk === "consequential" || policy.risk === "destructive"
        ? policy.confirmation === "trusted-client-required"
        : policy.confirmation === "none",
    ),
    true,
  );
  assert.deepEqual(
    MAIA_FEATURE_OPERATIONS.flatMap(({ method, policy }) =>
      policy.confirmation === "none" ? [] : [method],
    ),
    [
      "voice.pi.relay",
      "voice.managed-turn.confirm",
      "session.fork.confirm",
      "session.switch.confirm",
      "turn.send",
      "turn.steer.confirm",
      "project.create.confirm",
      "connection.system.confirm",
      "connection.upkeep.confirm",
      "connection.grant.set.confirm",
      "connection.pool.set.confirm",
      "interaction.respond",
      "approval.respond",
      "terminal.create",
      "terminal.input.write",
      "terminal.session.signal",
      "terminal.session.close",
      "session.adopt.confirm",
      "run.ledger.task.dispatch",
      "team-workspace.bootstrap.apply",
      "agents.change.confirm",
      "routine.create.confirm",
      "routine.disable.confirm",
      "routine.run.confirm",
      "routine.trigger.create.confirm",
      "webhooks.change.confirm",
      "node.reach.confirm",
      "node.pairing.confirm",
      "node.update.rollback.confirm",
      "skills.sync.confirm",
    ],
  );
});

test("keeps optional projections explicit and fail-closed", () => {
  assert.equal(
    MAIA_FEATURE_OPERATIONS.every(
      ({ policy, projections }) =>
        !policy.releaseQualified &&
        typeof projections.cli === "boolean" &&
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
    ownReceipt: true,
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
        "sha256:e5030bcce3c0757689cc72399ec1713198c773b1467695a25f7937c7163f0dba",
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

test("versions every Desktop feature by its identifier", () => {
  assert.deepEqual(
    desktopFeatures.map(({ id, schemaVersion }) => [id, schemaVersion]),
    desktopFeatures.map(({ id }) => [id, `maia.feature/${id}/v1`]),
  );
  assert.equal(
    desktopFeatures.every(
      ({ contributions }) => Object.values(contributions).flat().length === 0,
    ),
    true,
  );
});

test("projects only CLI-first local-node operations to the reviewed Desktop renderer", () => {
  assert.equal(desktopOperations.length, 65);
  assert.equal(
    desktopOperations.every(
      ({ policy, projections, sdk }) =>
        projections.desktop === "reviewed-renderer-local-node" &&
        projections.cli &&
        projections.mobile === false &&
        projections.voice === false &&
        sdk.client === "local-node" &&
        !policy.releaseQualified,
    ),
    true,
  );
});

test("gates exactly the consequential and destructive catalog operations natively", () => {
  assert.equal(
    desktopOperations.every(({ policy }) =>
      policy.risk === "consequential" || policy.risk === "destructive"
        ? policy.confirmation === "trusted-client-required" &&
          policy.receipt === "required"
        : policy.confirmation === "none",
    ),
    true,
  );
  assert.deepEqual(
    desktopOperations.flatMap(({ method, policy }) =>
      policy.confirmation === "none" ? [] : [[method, policy.risk]],
    ),
    [
      ["turn.send", "consequential"],
      ["project.create.confirm", "consequential"],
      ["connection.system.confirm", "consequential"],
      ["connection.upkeep.confirm", "consequential"],
      ["interaction.respond", "consequential"],
      ["approval.respond", "consequential"],
      ["terminal.create", "consequential"],
      ["terminal.input.write", "consequential"],
      ["terminal.session.signal", "destructive"],
      ["terminal.session.close", "destructive"],
      ["session.adopt.confirm", "consequential"],
    ],
  );
  assert.equal(
    desktopOperations
      .filter(({ policy }) => policy.risk === "read")
      .every(
        ({ policy }) =>
          policy.effectClass === "none" &&
          policy.idempotency === "none" &&
          policy.receipt === "none" &&
          !policy.revisionGuard,
      ),
    true,
  );
});

test("omits live terminal methods the Node reports as unavailable", () => {
  const methods = new Set<string>(
    desktopOperations.map(({ method }) => method),
  );
  assert.deepEqual(
    [
      "terminal.controller.renew",
      "terminal.observer.attach",
      "terminal.observer.resync",
    ].filter((method) => methods.has(method)),
    [],
  );
});
