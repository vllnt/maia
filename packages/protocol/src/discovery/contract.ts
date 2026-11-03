import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  ADOPTION_REFUSED_ERROR_CODE as adoptionrefusederrorcodeValue,
  ALREADY_ADOPTED_ERROR_CODE as alreadyadoptederrorcodeValue,
  DEFAULT_DISCOVERY_WINDOW_DAYS as defaultdiscoverywindowdaysValue,
  discoveredSessionEffectSchema,
  discoveryGroupEffectSchema,
  discoverySessionsListParametersEffectSchema,
  discoverySessionsListResultEffectSchema,
  MAX_DISCOVERY_GROUPS as maxdiscoverygroupsValue,
  MAX_DISCOVERY_PAGE_SIZE as maxdiscoverypagesizeValue,
  MAX_DISCOVERY_ROOTS as maxdiscoveryrootsValue,
  MAX_DISCOVERY_WINDOW_DAYS as maxdiscoverywindowdaysValue,
  MAX_HISTORY_PAGE_SIZE as maxhistorypagesizeValue,
  MAX_HISTORY_TEXT_CHARACTERS as maxhistorytextcharactersValue,
  sessionAdoptAlreadyAdoptedEffectSchema,
  sessionAdoptConfirmParametersEffectSchema,
  sessionAdoptConfirmResultEffectSchema,
  sessionAdoptPreviewParametersEffectSchema,
  sessionAdoptPreviewResultEffectSchema,
  sessionHistoryMessageEffectSchema,
  sessionHistoryReadParametersEffectSchema,
  sessionHistoryReadResultEffectSchema,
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
export const sessionAdoptAlreadyAdoptedSchema = makeEffectRuntimeSchema(
  sessionAdoptAlreadyAdoptedEffectSchema,
);
export type SessionAdoptAlreadyAdopted = InferRuntimeSchema<
  typeof sessionAdoptAlreadyAdoptedSchema
>;
/** A preview answers with a preview to confirm, or names the Session that already holds the claim. */
export type SessionAdoptPreviewOutcome =
  SessionAdoptAlreadyAdopted | SessionAdoptPreviewResult;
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
export const ADOPTION_REFUSED_ERROR_CODE: "adoption_refused" =
  adoptionrefusederrorcodeValue;
export const ALREADY_ADOPTED_ERROR_CODE: "already_adopted" =
  alreadyadoptederrorcodeValue;
export const DEFAULT_DISCOVERY_WINDOW_DAYS: number =
  defaultdiscoverywindowdaysValue;
export const MAX_DISCOVERY_GROUPS: number = maxdiscoverygroupsValue;
export const MAX_DISCOVERY_PAGE_SIZE: number = maxdiscoverypagesizeValue;
export const MAX_DISCOVERY_ROOTS: number = maxdiscoveryrootsValue;
export const MAX_DISCOVERY_WINDOW_DAYS: number = maxdiscoverywindowdaysValue;
export const MAX_HISTORY_PAGE_SIZE: number = maxhistorypagesizeValue;
export const MAX_HISTORY_TEXT_CHARACTERS: number =
  maxhistorytextcharactersValue;
