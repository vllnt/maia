import { Effect } from "effect";

import { endSession, type SessionPlatform } from "../platform/browser/index.js";

import type { SignInStatus } from "./status.js";

/**
 * Signs the page out: ends the session at the Node and forgets the stored
 * session value, then moves the page to `signed-out`, which the gate shows as
 * "Sign in again". The page ends signed out whatever the Node answered.
 */
export const signOut = (
  status: SignInStatus,
  platform: SessionPlatform,
): Effect.Effect<void> =>
  endSession(platform).pipe(
    Effect.andThen(
      Effect.sync(() => {
        status.set("signed-out");
      }),
    ),
  );
