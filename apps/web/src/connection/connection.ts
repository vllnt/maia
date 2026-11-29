import { nextCompactId } from "@maiaos/client-core/id-generator";
import { createLocalNodeClient, type LocalNodeClient } from "@maiaos/sdk";
import { createBrowserTransport } from "@maiaos/sdk/browser";
import {
  clearSession,
  createBrowserStreamRelay,
  makeNodeChangeSource,
  makeSignInStatus,
  type NodeChangeSource,
  readSession,
  type SignInPlatform,
  type SignInStatus,
  signInWithPaste,
  signOut,
  startSession,
} from "@maiaos/sdk/browser/effect";
import { Context, Effect, Option, Queue, Stream } from "effect";

import {
  type ChangeFeed,
  type Link,
  makeChangeFeed,
  makeLink,
  watchedRelay,
} from "./changes";
import { makeReadGate, type ReadGate } from "./gate";
import { checkSession, type Recheck, recheckSession } from "./recheck";

/** Whether the page checks its session again after a 401, which React reads through `useSyncExternalStore`. */
export type Reconnecting = {
  readonly current: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
};

const makeFlag = () => {
  let value = false;
  const listeners = new Set<() => void>();
  return {
    current: () => value,
    set: (next: boolean) => {
      if (next === value) return;
      value = next;
      listeners.forEach((listener) => {
        listener();
      });
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/** What the page's one connection to its Node offers: the typed clients, the sign-in state and the sign-in programs. */
export type ConnectionService = {
  /** The page's change signals, which live reads take as their `wake` (`followChanges`). */
  readonly changes: ChangeFeed;
  /** The client of writes: each request goes to the Node once, unchanged. */
  readonly client: LocalNodeClient;
  /** Forgets the answers `reads` holds: a write that changed something runs it. */
  readonly forgetReads: Effect.Effect<void>;
  /** Forgets the answers `reads` holds for one operation, as `session.history.read` after the events show a turn moved on. */
  readonly forgetReadsOf: (method: string) => Effect.Effect<void>;
  /**
   * The client of reads, through the page's read gate (`makeReadGate`): the
   * same read shares one request and its answer for 2 s, at most four go at
   * once, and a read the Node turns away as busy goes again.
   */
  readonly reads: LocalNodeClient;
  /** True while the page checks a 401 again: it shows "reconnecting" and keeps its sign-in. */
  readonly reconnecting: Reconnecting;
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
 * What the page does about a 401: show "reconnecting" and check the session
 * again (`recheck`), one check at a time; remove the stored session value
 * when the check proves the session ended, and never before. The check
 * ends the session it checked and no other: a sign-in pasted while it ran
 * stays.
 */
const refusalsOf = (
  platform: SignInPlatform,
  status: SignInStatus,
  recheck: typeof recheckSession,
) => {
  const reconnecting = makeFlag();
  const storedSession = () =>
    Option.getOrUndefined(readSession(platform.storage));
  const settle = (checked: string | undefined) => (found: Recheck) =>
    Effect.sync(() => {
      reconnecting.set(false);
      if (found === "holds" || storedSession() !== checked) return;
      clearSession(platform.storage);
      status.set("signed-out");
    });
  const onRefused = (client: () => LocalNodeClient) => () => {
    // The check's own 401s land here too, while it runs.
    if (reconnecting.current()) return;
    reconnecting.set(true);
    Effect.runFork(
      recheck(Effect.suspend(() => checkSession(client()))).pipe(
        Effect.flatMap(settle(storedSession())),
      ),
    );
  };
  return { onRefused, reconnecting };
};

/** What the SDK's browser transport and stream relays take: the origin that served the page, and the stored session. */
const browserOptionsOf = (platform: SignInPlatform, onRefused: () => void) => ({
  ...(platform.fetch === undefined ? {} : { fetch: platform.fetch }),
  onSignedOut: onRefused,
  origin: platform.location.origin,
  session: () => Option.getOrUndefined(readSession(platform.storage)),
});

/**
 * The browser's change source over the page's origin and stored session:
 * each subscription takes its own one-use ticket, and the Node changes'
 * socket tells `link` whether it delivers.
 */
const browserSourceOf =
  (options: ReturnType<typeof browserOptionsOf>) =>
  (link: Link): NodeChangeSource =>
    makeNodeChangeSource(
      {
        changes: watchedRelay(createBrowserStreamRelay(options), link),
        session: createBrowserStreamRelay(options),
      },
      nextCompactId,
    );

/**
 * The instance the Node runs now, from `node.status`. A read the caller gives
 * up on aborts its request, so the transport cancels it and frees its place.
 */
const instanceIdOf = (client: LocalNodeClient) =>
  nextCompactId("panel").pipe(
    Effect.flatMap((messageId) =>
      Effect.tryPromise((signal) => client.status({ messageId, signal })),
    ),
    Effect.map(({ instanceId }) => instanceId),
  );

/** The sign-in state as a stream: whether the page holds a sign-in, now and at each change. */
const signedInOf = (status: SignInStatus): Stream.Stream<boolean> =>
  Stream.callback<boolean>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const tell = () => {
          Queue.offerUnsafe(queue, status.current() === "signed-in");
        };
        tell();
        return status.subscribe(tell);
      }),
      (leave) => Effect.sync(leave),
    ),
  );

/** Starts the page's session: removes a `#code=` fragment from the address, then redeems it. */
const startOf = (platform: SignInPlatform, status: SignInStatus) =>
  startSession(platform).pipe(
    Effect.flatMap((state) =>
      Effect.sync(() => {
        status.set(state);
      }),
    ),
  );

/**
 * The held answers belong to the sign-in that read them: every change of the
 * sign-in (a sign-in, a pasted one, a sign-out, the recheck's end) forgets
 * them, so the next sign-in never reads the last one's answers.
 */
const forgetOnSignInChange = (
  status: SignInStatus,
  gate: ReadGate,
): ReadGate => {
  status.subscribe(() => {
    Effect.runSync(gate.forget);
  });
  return gate;
};

/** The page's change feed over its client, its read gate and its sign-in. */
export const changeFeedOf = (
  page: {
    readonly client: LocalNodeClient;
    readonly gate: ReadGate;
    readonly status: SignInStatus;
  },
  sourceOf: (link: Link) => NodeChangeSource,
): ChangeFeed => {
  const link = makeLink();
  return makeChangeFeed({
    forget: page.gate.forget,
    instanceId: instanceIdOf(page.client),
    link,
    signedIn: signedInOf(page.status),
    source: sourceOf(link),
  });
};

/**
 * The one transport the app reaches its Node through: the SDK's browser
 * transport, which posts every operation to the origin that served the page.
 * A 401 does not prove the session ended: the Node answers 401 while it
 * serves no panel, during a restart or on its private listener. So a 401
 * makes the page show "reconnecting" and check the session again with
 * backoff (`recheckSession`); refusals that repeat remove the stored session
 * value and move the page to `signed-out`, in this tab and so in every other.
 * Live reads follow the Node's changes over the browser's change source, or
 * over the one a host or a test gives (`changeSource`).
 */
export const makeConnection = (
  platform: SignInPlatform,
  recheck: typeof recheckSession = recheckSession,
  changeSource?: (link: Link) => NodeChangeSource,
): ConnectionService => {
  const status = makeSignInStatus();
  const refusals = refusalsOf(platform, status, recheck);
  const options = browserOptionsOf(
    platform,
    refusals.onRefused(() => client),
  );
  const transport = createBrowserTransport(options);
  const client = createLocalNodeClient(transport);
  const gate = forgetOnSignInChange(status, makeReadGate(transport));
  return {
    changes: changeFeedOf(
      { client, gate, status },
      changeSource ?? browserSourceOf(options),
    ),
    client,
    forgetReads: gate.forget,
    forgetReadsOf: gate.forgetOf,
    reads: createLocalNodeClient(gate.transport),
    reconnecting: refusals.reconnecting,
    signInWithPaste: (pasted) => signInWithPaste(status, platform, pasted),
    signOut: signOut(status, platform),
    start: startOf(platform, status),
    status,
  };
};
