import type { RunLedgerTaskSummary } from "../run-ledger/index.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  BOARD_SCHEMA_VERSION as schemaVersion,
  BOARD_TASK_STATE_OF_LEDGER_STATE as stateOfLedgerState,
  boardActorEffectSchema,
  boardEffectSchema,
  boardLimitsEffectSchema,
  boardMessageEffectSchema,
  boardMessageLimitRefusal as messageLimitRefusal,
  boardPathEffectSchema,
  boardTaskStateEffectSchema,
  boardThreadEffectSchema,
  DEFAULT_BOARD_LIMITS as defaultLimits,
  MAX_BOARD_LABELS as maximumLabels,
  MAX_BOARD_LINKS as maximumLinks,
  MAX_BOARD_MESSAGE_BYTES as maximumMessageBytes,
  MAX_BOARD_PATH_LENGTH as maximumPathLength,
} from "./effect-schema.js";

/** Typed failures a board client can branch on. */
export const BOARD_ERROR_CODES = ["board_limit_exceeded"] as const;
export type BoardErrorCode = (typeof BOARD_ERROR_CODES)[number];

const make = makeEffectRuntimeSchema;

export const boardSchema = make(boardEffectSchema);
export type Board = InferRuntimeSchema<typeof boardSchema>;
export const boardPathSchema = make(boardPathEffectSchema);
export type BoardPath = InferRuntimeSchema<typeof boardPathSchema>;
export const boardThreadSchema = make(boardThreadEffectSchema);
export type BoardThread = InferRuntimeSchema<typeof boardThreadSchema>;
export const boardMessageSchema = make(boardMessageEffectSchema);
export type BoardMessage = InferRuntimeSchema<typeof boardMessageSchema>;
export const boardTaskStateSchema = make(boardTaskStateEffectSchema);
export type BoardTaskState = InferRuntimeSchema<typeof boardTaskStateSchema>;
export const boardActorSchema = make(boardActorEffectSchema);
export type BoardActor = InferRuntimeSchema<typeof boardActorSchema>;
export const boardLimitsSchema = make(boardLimitsEffectSchema);
export type BoardLimits = InferRuntimeSchema<typeof boardLimitsSchema>;

// Keep public declarations independent of the private Effect schema module.
export const BOARD_SCHEMA_VERSION: "maia.board/v1" = schemaVersion;
export const BOARD_TASK_STATE_OF_LEDGER_STATE: Readonly<
  Record<RunLedgerTaskSummary["state"], BoardTaskState>
> = stateOfLedgerState;
export const DEFAULT_BOARD_LIMITS: BoardLimits = defaultLimits;
export const MAX_BOARD_LABELS: number = maximumLabels;
export const MAX_BOARD_LINKS: number = maximumLinks;
export const MAX_BOARD_MESSAGE_BYTES: number = maximumMessageBytes;
export const MAX_BOARD_PATH_LENGTH: number = maximumPathLength;
type MessageDraft = {
  readonly labels: readonly unknown[];
  readonly links: readonly unknown[];
  readonly text: string;
};
export const boardMessageLimitRefusal: (
  message: MessageDraft,
  limits: BoardLimits,
) => string | undefined = messageLimitRefusal;
