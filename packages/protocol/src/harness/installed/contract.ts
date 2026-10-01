import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  installedHarnessListParametersEffectSchema,
  installedHarnessListResultEffectSchema,
} from "./effect-schema.js";

export const installedHarnessListParametersSchema = makeEffectRuntimeSchema(
  installedHarnessListParametersEffectSchema,
);
export type InstalledHarnessListParameters = InferRuntimeSchema<
  typeof installedHarnessListParametersSchema
>;

export const installedHarnessListResultSchema = makeEffectRuntimeSchema(
  installedHarnessListResultEffectSchema,
);
export type InstalledHarnessListResult = InferRuntimeSchema<
  typeof installedHarnessListResultSchema
>;

export type InstalledHarnessInventoryItem =
  InstalledHarnessListResult["items"][number];
export type InstalledHarnessId = InstalledHarnessInventoryItem["harnessId"];
export type InstalledHarnessDisplayName =
  InstalledHarnessInventoryItem["displayName"];
export type InstalledHarnessInventoryStatus =
  InstalledHarnessInventoryItem["status"];
export type InstalledHarnessInventoryReason = Extract<
  InstalledHarnessInventoryItem,
  { readonly detected: false }
>["reason"];

export { INSTALLED_HARNESS_LIST_SCHEMA_VERSION } from "./version.js";
