import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";
import { SESSION_TEARDOWN_REASON_CODES } from "../effect-schema.js";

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

/** The reason codes each unsuccessful state may carry. */
const REASON_CODES_BY_STATE: Readonly<
  Record<
    "failed" | "skipped",
    readonly (typeof SESSION_TEARDOWN_REASON_CODES)[number][]
  >
> = {
  failed: ["script_failed", "timed_out"],
  skipped: ["unconfirmed", "unreadable"],
};

/**
 * The payload of `session.teardown.completed`: how the teardown before a
 * worktree's removal ended. A failure or a skip carries its reason code and a
 * success none; the digest names the confirmed scripts once the teardown
 * started. A failure carries `script_failed` or `timed_out`, a skip
 * `unconfirmed` or `unreadable`. The words of the reason stay in the Node's
 * log.
 */
export const sessionTeardownCompletedEffectSchema = Schema.Struct({
  reasonCode: Schema.optional(Schema.Literals(SESSION_TEARDOWN_REASON_CODES)),
  sessionId: id,
  state: Schema.Literals(["failed", "skipped", "succeeded"]),
  teardownDigest: Schema.optional(scriptDigestEffectSchema),
}).check(
  Schema.makeFilter(
    (payload) =>
      payload.state === "succeeded"
        ? payload.reasonCode === undefined
        : payload.reasonCode !== undefined &&
          REASON_CODES_BY_STATE[payload.state].includes(payload.reasonCode),
    {
      expected:
        "no reason code with a success, and one of its state's codes with a failure or a skip",
    },
  ),
);
