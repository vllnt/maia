import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sessionActivityChangedEffectSchema,
  sessionActivityEffectSchema,
} from "./session-activity-effect-schema.js";

/**
 * The subject kind of `session.activity.changed`: the subject ID is the
 * Session ID, and the subject's sequence counts activity events alone. Never
 * compare it with a Session's revision.
 */
export const SESSION_ACTIVITY_SUBJECT_TYPE = "session-activity";

export const sessionActivitySchema = makeEffectRuntimeSchema(
  sessionActivityEffectSchema,
);
export type SessionActivity = InferRuntimeSchema<typeof sessionActivitySchema>;

export const sessionActivityChangedSchema = makeEffectRuntimeSchema(
  sessionActivityChangedEffectSchema,
);
export type SessionActivityChanged = InferRuntimeSchema<
  typeof sessionActivityChangedSchema
>;
