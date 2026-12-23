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
  type Revocation,
  type SignInPlatform,
  type SignInStatus,
  signInWithPaste,
  signOut,
  startSession,
} from "@maiaos/sdk/browser/effect";
import { Context, Effect, Option, Queue, Stream } from "effect";

import {
  type ConnectionState,
  type LinkState,
  makeCell,
  makeLinkState,
  type Tries,
  type Watched,
} from "../link-state";
import { NO_PEERS, type PeerTabs } from "../sign-in";
import {
  type Check,
  checkSession,
  type CheckWait,
  type Recheck,
  recheckSession,
} from "../sign-in";

import {
  type ChangeFeed,
  type Link,
  makeChangeFeed,
  makeLink,
  watchedRelay,
} from "./changes";
import { makeReadGate, type ReadGate } from "./gate";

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
  /** Ends the wait of every try of the Node now (the change feed's and the session check's), and forgets the held reads. */
  readonly retryNow: Effect.Effect<void>;
  readonly signInWithPaste: (pasted: string) => Effect.Effect<void>;
  /** Signs this tab and the origin's other tabs out, and says whether the Node confirmed it ended the session. */
  readonly signOut: Effect.Effect<Revocation>;
  /** Starts the page's session: removes a `#code=` fragment from the address, then redeems it. */
  readonly start: Effect.Effect<void>;
  /** How the link to the Node stands: connected, reconnecting, offline or signed out by the Node (`ConnectionState`). */
  readonly state: Watched<ConnectionState>;
  readonly status: SignInStatus;
  /** True when the Node did not confirm it ended the session of this tab's last sign-out: the bar says so. */
  readonly unconfirmedSignOut: Watched<boolean>;
  /**
   * How long a write waits for the Node's answer before the page calls it
   * unanswered, in milliseconds; absent, 30 s. A shell may hold a write
   * behind its native confirmation sheet, so its page waits as long as the
   * sheet may stay open.
   */
  readonly writeDeadlineMillis?: number;
};

export class Connection extends Context.Service<
  Connection,
  ConnectionService
>()("@maiaos/web/Connection") {}

/** Checks the session again after a 401, waiting with `wait` between two checks (`recheckSession`). */
export type Rechecker = (
  check: Effect.Effect<Check>,
  wait: CheckWait,
) => Effect.Effect<Recheck>;

/** The page whose session a 401 puts in doubt: where it keeps the session, and its sign-in state. */
type RefusedPage = {
  readonly platform: SignInPlatform;
  readonly status: SignInStatus;
};

/**
 * Ends a check of the session: `link` hears whether it ended the session
 * it checked, and in that case alone the stored session value goes and the page
 * signs out. A sign-in pasted while the check ran stays, and shows no
 * expired session.
 */
const settleOf =
  ({ platform, status }: RefusedPage, link: LinkState) =>
  (checked: string | undefined, found: Recheck) => {
    const ended =
      found === "ended" &&
      Option.getOrUndefined(readSession(platform.storage)) === checked;
    return link.checkSettled(ended).pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (!ended) return;
          clearSession(platform.storage);
          status.set("signed-out");
        }),
      ),
    );
  };

/**
 * What the page does about a 401: check the session again (`recheck`), one
 * check at a time, while `link` shows each wait as reconnecting; remove the
 * stored session value when the check proves the session ended, and never
 * before (`settleOf`).
 */
const refusalsOf = (page: RefusedPage, recheck: Rechecker, link: LinkState) => {
  let checking = false;
  const settle = settleOf(page, link);
  return (client: () => LocalNodeClient) => () => {
    if (checking) return;
    checking = true;
    const checked = Option.getOrUndefined(readSession(page.platform.storage));
    Effect.runFork(
      recheck(
        Effect.suspend(() => checkSession(client())),
        link.checkWait,
      ).pipe(
        Effect.flatMap((found) => settle(checked, found)),
        Effect.ensuring(
          Effect.sync(() => {
            checking = false;
          }),
        ),
      ),
    );
  };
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
  feed: { readonly streams?: boolean; readonly tries?: Tries } = {},
): ChangeFeed => {
  const { streams = true, tries } = feed;
  const link = makeLink();
  return makeChangeFeed({
    forget: page.gate.forget,
    instanceId: instanceIdOf(page.client),
    link,
    signedIn: signedInOf(page.status),
    source: sourceOf(link),
    streams,
    ...(tries === undefined ? {} : { tries }),
  });
};

/**
 * This tab's sign-out: the SDK forgets the stored session value, the origin's
 * other tabs sign out at once, before the Node answers (a tab that closes
 * while it waits has told them), then the SDK ends the session at the Node
 * and says whether the Node confirmed it, and the page keeps an unconfirmed
 * answer for the bar. So no tab keeps a session value the Node may still
 * accept. A sign-out in another tab forgets the stored
 * session value here and signs this tab out; a sign-in forgets the last
 * sign-out's answer.
 */
const signOutPartsOf = (
  platform: SignInPlatform,
  status: SignInStatus,
  peers: PeerTabs,
) => {
  const unconfirmedSignOut = makeCell(false);
  peers.onSignOut(() => {
    clearSession(platform.storage);
    status.set("signed-out");
  });
  status.subscribe(() => {
    if (status.current() === "signed-in") unconfirmedSignOut.set(false);
  });
  const ended = (answer: Revocation) =>
    Effect.sync(() => {
      unconfirmedSignOut.set(answer === "unconfirmed");
    });
  return {
    signOut: signOut(status, platform, peers.announceSignOut).pipe(
      Effect.tap(ended),
    ),
    unconfirmedSignOut,
  };
};

/** The connection's state over `status`: a sign-in clears an expired session. */
const linkStateOf = (status: SignInStatus): LinkState => {
  const link = makeLinkState();
  status.subscribe(() => {
    if (status.current() === "signed-in") Effect.runSync(link.signedIn);
  });
  return link;
};

/** The page's sign-in state, the connection's state over it, and what the page does about a 401. */
const sessionPartsOf = (platform: SignInPlatform, recheck: Rechecker) => {
  const status = makeSignInStatus();
  const link = linkStateOf(status);
  return {
    link,
    onRefused: refusalsOf({ platform, status }, recheck, link),
    status,
  };
};

/** The connection's state, and its Retry now, which also forgets the held reads so the next read asks the Node. */
const linkPartsOf = (link: LinkState, gate: ReadGate) => ({
  retryNow: link.retryNow.pipe(Effect.andThen(gate.forget)),
  state: link.state,
});

/** What a host or a test gives the connection besides its platform. */
type ConnectionOptions = {
  /** The change source live reads follow; absent: the browser's. */
  readonly changeSource?: (link: Link) => NodeChangeSource;
  /** The origin's other tabs a sign-out signs out; absent: none. */
  readonly peers?: PeerTabs;
};

/**
 * The one transport the app reaches its Node through: the SDK's browser
 * transport, which posts every operation to the origin that served the page.
 * A 401 does not prove the session ended: the Node answers 401 while it
 * serves no panel, during a restart or on its private listener. So a 401
 * makes the page check the session again with backoff (`recheckSession`),
 * showing "reconnecting" while it waits; refusals that repeat remove the
 * stored session value and move the page to `signed-out`, in this tab and
 * so in every other, and the state says the session expired. The change
 * feed's failed tries show "reconnecting", then "offline" (`state`), and
 * `retryNow` ends every wait.
 * A sign-out here signs out the origin's other tabs (`peers`).
 * Live reads follow the Node's changes over the browser's change source, or
 * over the one a host or a test gives (`changeSource`).
 */
export const makeConnection = (
  platform: SignInPlatform,
  recheck: Rechecker = recheckSession,
  { changeSource, peers = NO_PEERS }: ConnectionOptions = {},
): ConnectionService => {
  const { link, onRefused, status } = sessionPartsOf(platform, recheck);
  const options = browserOptionsOf(
    platform,
    onRefused(() => client),
  );
  const transport = createBrowserTransport(options);
  const client = createLocalNodeClient(transport);
  const gate = forgetOnSignInChange(status, makeReadGate(transport));
  return {
    changes: changeFeedOf(
      { client, gate, status },
      changeSource ?? browserSourceOf(options),
      { tries: link.feedTries },
    ),
    client,
    forgetReads: gate.forget,
    forgetReadsOf: gate.forgetOf,
    reads: createLocalNodeClient(gate.transport),
    signInWithPaste: (pasted) => signInWithPaste(status, platform, pasted),
    start: startOf(platform, status),
    status,
    ...linkPartsOf(link, gate),
    ...signOutPartsOf(platform, status, peers),
  };
};
