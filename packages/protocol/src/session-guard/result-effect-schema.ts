import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
} from "../envelope/effect-schema.js";

import { projectGuardEffectSchema } from "./request-effect-schema.js";

export const PROJECT_GUARD_AGGREGATE_TYPE = "project_guard";

export const projectGuardShowResultEffectSchema = Schema.Struct({
  guard: projectGuardEffectSchema,
  method: Schema.Literal("project.guard.show"),
});

const projectGuardSetStructEffectSchema = Schema.Struct({
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  expectedRevision: aggregateRevisionEffectSchema,
  guard: projectGuardEffectSchema,
  method: Schema.Literal("project.guard.set"),
  receipt: commandReceiptEffectSchema,
});

export const projectGuardSetResultEffectSchema =
  projectGuardSetStructEffectSchema.check(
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
          "set Project guards advanced by one revision and bound to their receipt",
      },
    ),
  );

export const projectGuardResultEffectSchema = Schema.Union([
  projectGuardSetResultEffectSchema,
  projectGuardShowResultEffectSchema,
]);
