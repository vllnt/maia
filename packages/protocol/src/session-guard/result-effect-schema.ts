import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  approvalGrantsEffectSchema,
  browserNetworkEffectSchema,
  projectGuardConfirmationEffectFields,
  projectGuardEffectSchema,
  sessionGuardLimitsEffectSchema,
} from "./request-effect-schema.js";

export const PROJECT_GUARD_AGGREGATE_TYPE = "project_guard";

export const projectGuardShowResultEffectSchema = Schema.Struct({
  guard: projectGuardEffectSchema,
  method: Schema.Literal("project.guard.show"),
});

/** The current guard, the proposed limits and the one-time proof that binds them. */
export const projectGuardPreviewResultEffectSchema = Schema.Struct({
  ...projectGuardConfirmationEffectFields,
  actorId: id,
  /** The grants the confirmed change would leave: the named ones moved, the rest as now. */
  approvalGrants: approvalGrantsEffectSchema,
  /** The browser network the confirmed change would leave. */
  browserNetwork: browserNetworkEffectSchema,
  commandId: id,
  current: projectGuardEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
  limits: sessionGuardLimitsEffectSchema,
  method: Schema.Literal("project.guard.preview"),
  projectId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      value.current.projectId === value.projectId &&
      value.current.revision === value.expectedRevision &&
      Date.parse(value.issuedAt) < Date.parse(value.expiresAt),
    { expected: "a preview of the Project's current guard, before it expires" },
  ),
);

const projectGuardConfirmStructEffectSchema = Schema.Struct({
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  expectedRevision: aggregateRevisionEffectSchema,
  guard: projectGuardEffectSchema,
  inputDigest: projectGuardConfirmationEffectFields.inputDigest,
  method: Schema.Literal("project.guard.confirm"),
  receipt: commandReceiptEffectSchema,
});

export const projectGuardConfirmResultEffectSchema =
  projectGuardConfirmStructEffectSchema.check(
    Schema.makeFilter(
      (value) =>
        value.guard.source === "project" &&
        BigInt(value.guard.revision) === BigInt(value.expectedRevision) + 1n &&
        value.receipt.commandId === value.commandId &&
        value.receipt.method === value.method &&
        value.receipt.target.type === PROJECT_GUARD_AGGREGATE_TYPE &&
        value.receipt.target.id === value.guard.projectId &&
        value.receipt.aggregateRevision === value.guard.revision,
      {
        expected:
          "confirmed Project guards advanced by one revision and bound to their receipt",
      },
    ),
  );

export const projectGuardResultEffectSchema = Schema.Union([
  projectGuardConfirmResultEffectSchema,
  projectGuardPreviewResultEffectSchema,
  projectGuardShowResultEffectSchema,
]);
