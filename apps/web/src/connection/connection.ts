import { createLocalNodeClient, type LocalNodeClient } from "@maiaos/sdk";
import { createBrowserTransport } from "@maiaos/sdk/browser";
import {
  clearSession,
  makeSignInStatus,
  readSession,
  type SignInPlatform,
  type SignInStatus,
  signInWithPaste,
  signOut,
  startSession,
} from "@maiaos/sdk/browser/effect";
import { Context, Effect, Option } from "effect";

/** What the page's one connection to its Node offers: the typed client, the sign-in state and the sign-in programs. */
export type ConnectionService = {
  readonly client: LocalNodeClient;
  readonly signInWithPaste: (pasted: string) => Effect.Effect<void>;
  readonly signOut: Effect.Effect<void>;
  /** Starts the page's session: removes a `#code=` fragment from the address, then redeems it. */
  readonly start: Effect.Effect<void>;
  readonly status: SignInStatus;
};

export class Connection extends Context.Service<
  Connection,
  ConnectionService
>()("@maiaos/web/Connection") {}

/**
 * The one transport the app reaches its Node through: the SDK's browser
 * transport, which posts every operation to the origin that served the page.
 * A 401 means the session ended, so the stored session value goes and the
 * page moves to `signed-out`.
 */
export const makeConnection = (platform: SignInPlatform): ConnectionService => {
  const status = makeSignInStatus();
  const transport = createBrowserTransport({
    ...(platform.fetch === undefined ? {} : { fetch: platform.fetch }),
    onSignedOut: () => {
      clearSession(platform.storage);
      status.set("signed-out");
    },
    origin: platform.location.origin,
    session: () => Option.getOrUndefined(readSession(platform.storage)),
  });
  return {
    client: createLocalNodeClient(transport),
    signInWithPaste: (pasted) => signInWithPaste(status, platform, pasted),
    signOut: signOut(status, platform),
    start: startSession(platform).pipe(
      Effect.flatMap((state) =>
        Effect.sync(() => {
          status.set(state);
        }),
      ),
    ),
    status,
  };
};
