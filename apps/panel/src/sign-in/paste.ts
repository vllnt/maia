import { Effect } from "effect";

import {
  codeOfPaste,
  redeemCode,
  type SessionPlatform,
  type SignIn,
} from "../platform/browser/index.js";

import type { SignInStatus } from "./status.js";

/**
 * Signs the page in with the text a person pasted into the sign-in form: the link
 * `maia panel open` printed, or its bare code. The page shows `starting` while
 * the Node answers, then `signed-in` or `refused`. The code goes in the
 * request body alone: never the address or the history. Pasted text that
 * holds no code gets the same refusal, with no request.
 */
export const signInWithPaste = (
  status: SignInStatus,
  platform: SessionPlatform,
  pasted: string,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      status.set("starting");
    });
    const code = codeOfPaste(pasted);
    const next: SignIn =
      code === undefined ? "refused" : yield* redeemCode(platform, code);
    yield* Effect.sync(() => {
      status.set(next);
    });
  });
