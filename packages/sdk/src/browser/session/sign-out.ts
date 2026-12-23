import { Effect } from "effect";

import {
  endSession,
  type Revocation,
  type SessionPlatform,
} from "./session.js";
import type { SignInStatus } from "./status.js";

/**
 * Signs the page out: forgets the stored session value, runs `afterClear`,
 * ends the session at the Node, then moves the page to `signed-out`, which
 * the gate shows as "Sign in again". The page ends signed out whatever the
 * Node answered; the result says whether the Node confirmed it ended the
 * session.
 */
export const signOut = (
  status: SignInStatus,
  platform: SessionPlatform,
  afterClear?: Effect.Effect<void>,
): Effect.Effect<Revocation> =>
  endSession(platform, afterClear).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        status.set("signed-out");
      }),
    ),
  );
