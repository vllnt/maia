import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";

/** The SHA-256 of a confirmed setup and teardown script pair, in hex. */
const scriptDigestEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);

/**
 * The payload of `session.setup.completed`: how a coding Session's one-time
 * setup ended, with the digest of the script that ran, absent when no script
 * launched.
 */
export const sessionSetupCompletedEffectSchema = Schema.Struct({
  sessionId: id,
  setupDigest: Schema.optional(scriptDigestEffectSchema),
  state: Schema.Literals(["failed", "succeeded"]),
});

/**
 * Why a teardown failed or did not run: the scripts wait for a person's
 * confirmation, the Node could not read them, the script ran past its time
 * limit, or it failed otherwise.
 */
const sessionTeardownReasonCodeEffectSchema = Schema.Literals([
  "script_failed",
  "timed_out",
  "unconfirmed",
  "unreadable",
]);

/**
 * The payload of `session.teardown.completed`: how the teardown before a
 * worktree's removal ended. A failure or a skip carries its reason code and a
 * success none; the digest names the confirmed scripts once the teardown
 * started. The words of the reason stay in the Node's log.
 */
export const sessionTeardownCompletedEffectSchema = Schema.Struct({
  reasonCode: Schema.optional(sessionTeardownReasonCodeEffectSchema),
  sessionId: id,
  state: Schema.Literals(["failed", "skipped", "succeeded"]),
  teardownDigest: Schema.optional(scriptDigestEffectSchema),
}).check(
  Schema.makeFilter(
    (payload) =>
      (payload.state === "succeeded") === (payload.reasonCode === undefined),
    { expected: "a reason code with a failed or skipped teardown alone" },
  ),
);
