import { Config, Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

export const defaultAdmissionCaps = {
  defaultAccountSessions: 2,
  maximumActiveSessions: 8,
} as const;

export type AdmissionCaps = {
  readonly defaultAccountSessions: number;
  readonly maximumActiveSessions: number;
};

const sessionCap = (name: string, fallback: number) =>
  Config.Int(name).pipe(
    Config.withDefault(fallback),
    Effect.flatMap((value) =>
      Number.isInteger(value) && value >= 1 && value <= 64
        ? Effect.succeed(value)
        : Effect.fail(
            makeNodeRuntimeError(
              "configuration_invalid",
              `${name} must be an integer between 1 and 64.`,
            ),
          ),
    ),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "configuration_invalid",
        `${name} must be an integer between 1 and 64.`,
      ),
    ),
  );

/** Read once at database acquisition; live and durable admission share it. */
export const readAdmissionCaps = Effect.gen(function* () {
  return {
    defaultAccountSessions: yield* sessionCap(
      "MAIA_NODE_DEFAULT_ACCOUNT_SESSIONS",
      defaultAdmissionCaps.defaultAccountSessions,
    ),
    maximumActiveSessions: yield* sessionCap(
      "MAIA_NODE_MAX_ACTIVE_SESSIONS",
      defaultAdmissionCaps.maximumActiveSessions,
    ),
  } satisfies AdmissionCaps;
});
