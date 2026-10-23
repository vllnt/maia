import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  machineAssignmentEffectSchema,
  machineLeaseGrantEffectSchema,
  machineLeaseReportEffectSchema,
  machineSpoolStatusEffectSchema,
} from "./effect-schema.js";

export const machineAssignmentSchema = makeEffectRuntimeSchema(
  machineAssignmentEffectSchema,
);
export type MachineAssignment = InferRuntimeSchema<
  typeof machineAssignmentSchema
>;

export const machineLeaseGrantSchema = makeEffectRuntimeSchema(
  machineLeaseGrantEffectSchema,
);
export type MachineLeaseGrant = InferRuntimeSchema<
  typeof machineLeaseGrantSchema
>;

export const machineLeaseReportSchema = makeEffectRuntimeSchema(
  machineLeaseReportEffectSchema,
);
export type MachineLeaseReport = InferRuntimeSchema<
  typeof machineLeaseReportSchema
>;

export const machineSpoolStatusSchema = makeEffectRuntimeSchema(
  machineSpoolStatusEffectSchema,
);
export type MachineSpoolStatus = InferRuntimeSchema<
  typeof machineSpoolStatusSchema
>;

export * from "./policy.js";
