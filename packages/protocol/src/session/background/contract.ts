import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  MAX_SESSION_BACKGROUND_JOBS as maxJobs,
  MAX_SESSION_BACKGROUND_LABEL_LENGTH as maxLabel,
  SESSION_BACKGROUND_JOB_KINDS as kinds,
  SESSION_BACKGROUND_JOB_STATES as states,
  SESSION_BACKGROUND_TARGET_TYPE as targetType,
  sessionBackgroundCancelConfirmParametersEffectSchema,
  sessionBackgroundCancelConfirmResultEffectSchema,
  sessionBackgroundCancelPreviewParametersEffectSchema,
  sessionBackgroundCancelPreviewResultEffectSchema,
  sessionBackgroundJobEffectSchema,
  sessionBackgroundListParametersEffectSchema,
  sessionBackgroundListResultEffectSchema,
  sessionBackgroundMarkParametersEffectSchema,
  sessionBackgroundMarkResultEffectSchema,
} from "./effect-schema.js";

// Keep public declarations independent of the private Effect schema module.
export const SESSION_BACKGROUND_TARGET_TYPE: "session-background" = targetType;
export const MAX_SESSION_BACKGROUND_JOBS: number = maxJobs;
export const MAX_SESSION_BACKGROUND_LABEL_LENGTH: number = maxLabel;
export const SESSION_BACKGROUND_JOB_KINDS: readonly SessionBackgroundJob["kind"][] =
  kinds;
export const SESSION_BACKGROUND_JOB_STATES: readonly SessionBackgroundJob["state"][] =
  states;

export const sessionBackgroundJobSchema = makeEffectRuntimeSchema(
  sessionBackgroundJobEffectSchema,
);
export type SessionBackgroundJob = InferRuntimeSchema<
  typeof sessionBackgroundJobSchema
>;

export const sessionBackgroundListParametersSchema = makeEffectRuntimeSchema(
  sessionBackgroundListParametersEffectSchema,
);
export type SessionBackgroundListParameters = InferRuntimeSchema<
  typeof sessionBackgroundListParametersSchema
>;
export const sessionBackgroundListResultSchema = makeEffectRuntimeSchema(
  sessionBackgroundListResultEffectSchema,
);
export type SessionBackgroundListResult = InferRuntimeSchema<
  typeof sessionBackgroundListResultSchema
>;

export const sessionBackgroundMarkParametersSchema = makeEffectRuntimeSchema(
  sessionBackgroundMarkParametersEffectSchema,
);
export type SessionBackgroundMarkParameters = InferRuntimeSchema<
  typeof sessionBackgroundMarkParametersSchema
>;
export const sessionBackgroundMarkResultSchema = makeEffectRuntimeSchema(
  sessionBackgroundMarkResultEffectSchema,
);
export type SessionBackgroundMarkResult = InferRuntimeSchema<
  typeof sessionBackgroundMarkResultSchema
>;

export const sessionBackgroundCancelPreviewParametersSchema =
  makeEffectRuntimeSchema(sessionBackgroundCancelPreviewParametersEffectSchema);
export type SessionBackgroundCancelPreviewParameters = InferRuntimeSchema<
  typeof sessionBackgroundCancelPreviewParametersSchema
>;
export const sessionBackgroundCancelPreviewResultSchema =
  makeEffectRuntimeSchema(sessionBackgroundCancelPreviewResultEffectSchema);
export type SessionBackgroundCancelPreviewResult = InferRuntimeSchema<
  typeof sessionBackgroundCancelPreviewResultSchema
>;

export const sessionBackgroundCancelConfirmParametersSchema =
  makeEffectRuntimeSchema(sessionBackgroundCancelConfirmParametersEffectSchema);
export type SessionBackgroundCancelConfirmParameters = InferRuntimeSchema<
  typeof sessionBackgroundCancelConfirmParametersSchema
>;
export const sessionBackgroundCancelConfirmResultSchema =
  makeEffectRuntimeSchema(sessionBackgroundCancelConfirmResultEffectSchema);
export type SessionBackgroundCancelConfirmResult = InferRuntimeSchema<
  typeof sessionBackgroundCancelConfirmResultSchema
>;
/** The background-job requests, as the Node API takes them. */
export type SessionBackgroundRequestPayload =
  | {
      readonly method: "session.background.cancel.confirm";
      readonly parameters: SessionBackgroundCancelConfirmParameters;
    }
  | {
      readonly method: "session.background.cancel.preview";
      readonly parameters: SessionBackgroundCancelPreviewParameters;
    }
  | {
      readonly method: "session.background.list";
      readonly parameters: SessionBackgroundListParameters;
    }
  | {
      readonly method: "session.background.mark";
      readonly parameters: SessionBackgroundMarkParameters;
    };
