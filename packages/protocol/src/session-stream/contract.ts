import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sessionAttachFrameEffectSchema,
  sessionAttachSubscribeEffectSchema,
  sessionItemEffectSchema,
  sessionItemExtensionEffectSchema,
  sessionItemStatusEffectSchema,
  sessionOpenItemEffectSchema,
  sessionStreamRecordEffectSchema,
  sessionTurnStatusEffectSchema,
} from "./effect-schema.js";

/** One item of a turn: a message, reasoning summary, tool call, command and so on. */
export const sessionItemSchema = makeEffectRuntimeSchema(
  sessionItemEffectSchema,
);
export type SessionItem = InferRuntimeSchema<typeof sessionItemSchema>;
export type SessionItemKind = SessionItem["kind"];

export const sessionItemExtensionSchema = makeEffectRuntimeSchema(
  sessionItemExtensionEffectSchema,
);
export type SessionItemExtension = InferRuntimeSchema<
  typeof sessionItemExtensionSchema
>;

export const sessionItemStatusSchema = makeEffectRuntimeSchema(
  sessionItemStatusEffectSchema,
);
export type SessionItemStatus = InferRuntimeSchema<
  typeof sessionItemStatusSchema
>;

export const sessionTurnStatusSchema = makeEffectRuntimeSchema(
  sessionTurnStatusEffectSchema,
);
export type SessionTurnStatus = InferRuntimeSchema<
  typeof sessionTurnStatusSchema
>;

/**
 * One record of a Session's item stream. `item.delta` lives in the live lane; the
 * other types are durable. Every record carries the Session's owner sequence and the
 * Node epoch that assigned it.
 */
export const sessionStreamRecordSchema = makeEffectRuntimeSchema(
  sessionStreamRecordEffectSchema,
);
export type SessionStreamRecord = InferRuntimeSchema<
  typeof sessionStreamRecordSchema
>;

export const sessionOpenItemSchema = makeEffectRuntimeSchema(
  sessionOpenItemEffectSchema,
);
export type SessionOpenItem = InferRuntimeSchema<typeof sessionOpenItemSchema>;

export const sessionAttachSubscribeSchema = makeEffectRuntimeSchema(
  sessionAttachSubscribeEffectSchema,
);
export type SessionAttachSubscribe = InferRuntimeSchema<
  typeof sessionAttachSubscribeSchema
>;

export const sessionAttachFrameSchema = makeEffectRuntimeSchema(
  sessionAttachFrameEffectSchema,
);
export type SessionAttachFrame = InferRuntimeSchema<
  typeof sessionAttachFrameSchema
>;

export {
  MAX_SESSION_ATTACH_BATCH_RECORDS,
  MAX_SESSION_ATTACH_REPLAY_BYTES,
  MAX_SESSION_ATTACH_REPLAY_RECORDS,
  MAX_SESSION_HTML_FILE_BYTES,
  MAX_SESSION_ITEM_DIFF_BYTES,
  MAX_SESSION_ITEM_EXTENSION_BYTES,
  MAX_SESSION_ITEM_FIELD_BYTES,
  MAX_SESSION_ITEM_FILE_CHANGES,
  MAX_SESSION_ITEM_HTML_BYTES,
  MAX_SESSION_ITEM_OUTPUT_BYTES,
  MAX_SESSION_ITEM_PATH_BYTES,
  MAX_SESSION_ITEM_TEXT_BYTES,
  MAX_SESSION_OPEN_ITEMS,
  SESSION_ITEM_KINDS,
  SESSION_STREAM_SCHEMA_VERSION,
} from "./policy.js";
