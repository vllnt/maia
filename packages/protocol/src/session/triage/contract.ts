import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  sessionReadMarkParametersEffectSchema,
  sessionReadMarkResultEffectSchema,
  sessionSnoozeClearParametersEffectSchema,
  sessionSnoozeClearResultEffectSchema,
  sessionSnoozeSetParametersEffectSchema,
  sessionSnoozeSetResultEffectSchema,
  sessionTriageEffectSchema,
} from "./effect-schema.js";

export const sessionTriageSchema = makeEffectRuntimeSchema(
  sessionTriageEffectSchema,
);
export type SessionTriage = InferRuntimeSchema<typeof sessionTriageSchema>;

export const sessionReadMarkParametersSchema = makeEffectRuntimeSchema(
  sessionReadMarkParametersEffectSchema,
);
export type SessionReadMarkParameters = InferRuntimeSchema<
  typeof sessionReadMarkParametersSchema
>;
export const sessionReadMarkResultSchema = makeEffectRuntimeSchema(
  sessionReadMarkResultEffectSchema,
);
export type SessionReadMarkResult = InferRuntimeSchema<
  typeof sessionReadMarkResultSchema
>;

export const sessionSnoozeSetParametersSchema = makeEffectRuntimeSchema(
  sessionSnoozeSetParametersEffectSchema,
);
export type SessionSnoozeSetParameters = InferRuntimeSchema<
  typeof sessionSnoozeSetParametersSchema
>;
export const sessionSnoozeSetResultSchema = makeEffectRuntimeSchema(
  sessionSnoozeSetResultEffectSchema,
);
export type SessionSnoozeSetResult = InferRuntimeSchema<
  typeof sessionSnoozeSetResultSchema
>;

export const sessionSnoozeClearParametersSchema = makeEffectRuntimeSchema(
  sessionSnoozeClearParametersEffectSchema,
);
export type SessionSnoozeClearParameters = InferRuntimeSchema<
  typeof sessionSnoozeClearParametersSchema
>;
export const sessionSnoozeClearResultSchema = makeEffectRuntimeSchema(
  sessionSnoozeClearResultEffectSchema,
);
export type SessionSnoozeClearResult = InferRuntimeSchema<
  typeof sessionSnoozeClearResultSchema
>;
/** The triage requests, as the Node API takes them. */
export type SessionTriageRequestPayload =
  | {
      readonly method: "session.read.mark";
      readonly parameters: SessionReadMarkParameters;
    }
  | {
      readonly method: "session.snooze.clear";
      readonly parameters: SessionSnoozeClearParameters;
    }
  | {
      readonly method: "session.snooze.set";
      readonly parameters: SessionSnoozeSetParameters;
    };
