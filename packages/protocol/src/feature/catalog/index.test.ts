import assert from "node:assert/strict";

import { test } from "vitest";

import { APPROVAL_FEATURE } from "../../approval/index.js";
import type {
  MaiaFeatureDescriptor,
  MaiaFeatureOperationDescriptor,
} from "../descriptor/index.js";

import {
  CONNECTION_FEATURE,
  DISCOVERY_FEATURE,
  INTERACTION_FEATURE,
  PRESENTATION_FEATURE,
  PROJECT_WORKSPACE_FEATURE,
  RECEIPT_FEATURE,
  RUN_FEATURE,
  SESSION_FEATURE,
  TERMINAL_FEATURE,
} from "./index.js";

const features: readonly MaiaFeatureDescriptor[] = [
  SESSION_FEATURE,
  RECEIPT_FEATURE,
  PROJECT_WORKSPACE_FEATURE,
  CONNECTION_FEATURE,
  INTERACTION_FEATURE,
  APPROVAL_FEATURE,
  RUN_FEATURE,
  PRESENTATION_FEATURE,
  TERMINAL_FEATURE,
  DISCOVERY_FEATURE,
];
const operations: readonly MaiaFeatureOperationDescriptor[] = features.flatMap(
  (feature) => feature.operations,
);

test("versions every catalog feature by its identifier", () => {
  assert.deepEqual(
    features.map(({ id, schemaVersion }) => [id, schemaVersion]),
    features.map(({ id }) => [id, `maia.feature/${id}/v1`]),
  );
  assert.equal(
    features.every(
      ({ contributions }) => Object.values(contributions).flat().length === 0,
    ),
    true,
  );
});

test("projects only CLI-first local-node operations to the reviewed Desktop renderer", () => {
  assert.equal(operations.length, 60);
  assert.equal(
    operations.every(
      ({ policy, projections, sdk }) =>
        projections.desktop === "reviewed-renderer-local-node" &&
        projections.cli !== false &&
        projections.cli.startsWith("maia ") &&
        projections.agent === false &&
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
    operations.every(({ policy }) =>
      policy.risk === "consequential" || policy.risk === "destructive"
        ? policy.confirmation === "trusted-client-required" &&
          policy.receipt === "required"
        : policy.confirmation === "none",
    ),
    true,
  );
  assert.deepEqual(
    operations.flatMap(({ method, policy }) =>
      policy.confirmation === "none" ? [] : [[method, policy.risk]],
    ),
    [
      ["turn.send", "consequential"],
      ["project.create.confirm", "consequential"],
      ["connection.system.confirm", "consequential"],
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
    operations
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
  const methods = new Set<string>(operations.map(({ method }) => method));
  assert.deepEqual(
    [
      "terminal.controller.renew",
      "terminal.observer.attach",
      "terminal.observer.resync",
    ].filter((method) => methods.has(method)),
    [],
  );
});
