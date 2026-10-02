import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  ADOPTION_REFUSED_ERROR_CODE as adoptionrefusederrorcodeValue,
  DEFAULT_DISCOVERY_WINDOW_DAYS as defaultdiscoverywindowdaysValue,
  discoveredSessionEffectSchema,
  discoveryGroupEffectSchema,
  discoverySessionsListParametersEffectSchema,
  discoverySessionsListResultEffectSchema,
  importT3ConfirmParametersEffectSchema,
  importT3ConfirmResultEffectSchema,
  importT3PreviewParametersEffectSchema,
  importT3PreviewResultEffectSchema,
  MAX_DISCOVERY_GROUPS as maxdiscoverygroupsValue,
  MAX_DISCOVERY_PAGE_SIZE as maxdiscoverypagesizeValue,
  MAX_DISCOVERY_ROOTS as maxdiscoveryrootsValue,
  MAX_DISCOVERY_WINDOW_DAYS as maxdiscoverywindowdaysValue,
  MAX_HISTORY_PAGE_SIZE as maxhistorypagesizeValue,
  MAX_HISTORY_TEXT_CHARACTERS as maxhistorytextcharactersValue,
  MAX_T3_IMPORT_KEYBINDINGS as maxt3importkeybindingsValue,
  MAX_T3_IMPORT_PROJECTS as maxt3importprojectsValue,
  MAX_T3_IMPORT_SCRIPTS as maxt3importscriptsValue,
  sessionAdoptConfirmParametersEffectSchema,
  sessionAdoptConfirmResultEffectSchema,
  sessionAdoptPreviewParametersEffectSchema,
  sessionAdoptPreviewResultEffectSchema,
  sessionHistoryMessageEffectSchema,
  sessionHistoryReadParametersEffectSchema,
  sessionHistoryReadResultEffectSchema,
  T3_SUPPORTED_SCHEMA_VERSION as t3supportedschemaversionValue,
  t3ImportProjectEffectSchema,
} from "./effect-schema.js";

export const discoverySessionsListParametersSchema = makeEffectRuntimeSchema(
  discoverySessionsListParametersEffectSchema,
);
export type DiscoverySessionsListParameters = InferRuntimeSchema<
  typeof discoverySessionsListParametersSchema
>;
export const discoverySessionsListResultSchema = makeEffectRuntimeSchema(
  discoverySessionsListResultEffectSchema,
);
export type DiscoverySessionsListResult = InferRuntimeSchema<
  typeof discoverySessionsListResultSchema
>;
export const discoveredSessionSchema = makeEffectRuntimeSchema(
  discoveredSessionEffectSchema,
);
export type DiscoveredSession = InferRuntimeSchema<
  typeof discoveredSessionSchema
>;
export const discoveryGroupSchema = makeEffectRuntimeSchema(
  discoveryGroupEffectSchema,
);
export type DiscoveryGroup = InferRuntimeSchema<typeof discoveryGroupSchema>;
export const sessionHistoryReadParametersSchema = makeEffectRuntimeSchema(
  sessionHistoryReadParametersEffectSchema,
);
export type SessionHistoryReadParameters = InferRuntimeSchema<
  typeof sessionHistoryReadParametersSchema
>;
export const sessionHistoryReadResultSchema = makeEffectRuntimeSchema(
  sessionHistoryReadResultEffectSchema,
);
export type SessionHistoryReadResult = InferRuntimeSchema<
  typeof sessionHistoryReadResultSchema
>;
export const sessionHistoryMessageSchema = makeEffectRuntimeSchema(
  sessionHistoryMessageEffectSchema,
);
export type SessionHistoryMessage = InferRuntimeSchema<
  typeof sessionHistoryMessageSchema
>;
export const sessionAdoptPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionAdoptPreviewParametersEffectSchema,
);
export type SessionAdoptPreviewParameters = InferRuntimeSchema<
  typeof sessionAdoptPreviewParametersSchema
>;
export const sessionAdoptPreviewResultSchema = makeEffectRuntimeSchema(
  sessionAdoptPreviewResultEffectSchema,
);
export type SessionAdoptPreviewResult = InferRuntimeSchema<
  typeof sessionAdoptPreviewResultSchema
>;
export const sessionAdoptConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionAdoptConfirmParametersEffectSchema,
);
export type SessionAdoptConfirmParameters = InferRuntimeSchema<
  typeof sessionAdoptConfirmParametersSchema
>;
export const sessionAdoptConfirmResultSchema = makeEffectRuntimeSchema(
  sessionAdoptConfirmResultEffectSchema,
);
export type SessionAdoptConfirmResult = InferRuntimeSchema<
  typeof sessionAdoptConfirmResultSchema
>;
export const importT3PreviewParametersSchema = makeEffectRuntimeSchema(
  importT3PreviewParametersEffectSchema,
);
export type ImportT3PreviewParameters = InferRuntimeSchema<
  typeof importT3PreviewParametersSchema
>;
export const importT3PreviewResultSchema = makeEffectRuntimeSchema(
  importT3PreviewResultEffectSchema,
);
export type ImportT3PreviewResult = InferRuntimeSchema<
  typeof importT3PreviewResultSchema
>;
export const importT3ConfirmParametersSchema = makeEffectRuntimeSchema(
  importT3ConfirmParametersEffectSchema,
);
export type ImportT3ConfirmParameters = InferRuntimeSchema<
  typeof importT3ConfirmParametersSchema
>;
export const importT3ConfirmResultSchema = makeEffectRuntimeSchema(
  importT3ConfirmResultEffectSchema,
);
export type ImportT3ConfirmResult = InferRuntimeSchema<
  typeof importT3ConfirmResultSchema
>;
export const t3ImportProjectSchema = makeEffectRuntimeSchema(
  t3ImportProjectEffectSchema,
);
export type T3ImportProject = InferRuntimeSchema<typeof t3ImportProjectSchema>;

export const ADOPTION_REFUSED_ERROR_CODE: "adoption_refused" =
  adoptionrefusederrorcodeValue;
export const DEFAULT_DISCOVERY_WINDOW_DAYS: number =
  defaultdiscoverywindowdaysValue;
export const MAX_DISCOVERY_GROUPS: number = maxdiscoverygroupsValue;
export const MAX_DISCOVERY_PAGE_SIZE: number = maxdiscoverypagesizeValue;
export const MAX_DISCOVERY_ROOTS: number = maxdiscoveryrootsValue;
export const MAX_DISCOVERY_WINDOW_DAYS: number = maxdiscoverywindowdaysValue;
export const MAX_HISTORY_PAGE_SIZE: number = maxhistorypagesizeValue;
export const MAX_HISTORY_TEXT_CHARACTERS: number =
  maxhistorytextcharactersValue;
export const MAX_T3_IMPORT_KEYBINDINGS: number = maxt3importkeybindingsValue;
export const MAX_T3_IMPORT_PROJECTS: number = maxt3importprojectsValue;
export const MAX_T3_IMPORT_SCRIPTS: number = maxt3importscriptsValue;
export const T3_SUPPORTED_SCHEMA_VERSION: 54 = t3supportedschemaversionValue;
