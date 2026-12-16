import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  sessionSetupCompletedEffectSchema,
  sessionTeardownCompletedEffectSchema,
} from "./effect-schema.js";

/**
 * The subject kind of `session.setup.completed`: the subject ID is the
 * Session ID, and its sequence counts setup outcomes alone. Never compare it
 * with a Session's revision.
 */
export const SESSION_SETUP_SUBJECT_TYPE = "session-worktree-setup";

/**
 * The subject kind of `session.teardown.completed`: the subject ID is the
 * Session ID, which records one teardown at most.
 */
export const SESSION_TEARDOWN_SUBJECT_TYPE = "session-worktree-teardown";

/** The payload version of `session.teardown.completed` that carries a reason code; version 1 held free text and is never read. */
export const SESSION_TEARDOWN_EVENT_VERSION = 2;

export const sessionSetupCompletedSchema = makeEffectRuntimeSchema(
  sessionSetupCompletedEffectSchema,
);

export const sessionTeardownCompletedSchema = makeEffectRuntimeSchema(
  sessionTeardownCompletedEffectSchema,
);

/** Why a teardown failed or did not run, as its event records it. */
export type SessionTeardownReasonCode = NonNullable<
  InferRuntimeSchema<typeof sessionTeardownCompletedSchema>["reasonCode"]
>;
