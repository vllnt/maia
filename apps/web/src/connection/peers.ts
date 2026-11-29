import { Effect, Option } from "effect";

/** The part of the browser's `BroadcastChannel` the page uses: one message out, and listening in. */
export type TabChannel = Pick<
  BroadcastChannel,
  "addEventListener" | "postMessage"
>;

/** How a page opens a channel: the window's own `BroadcastChannel`. */
export type OpenTabChannel = new (name: string) => TabChannel;

/** The origin's other tabs, which a sign-out in one tab signs out too. */
export type PeerTabs = {
  /** Tells every other tab of this origin that this one signed out. */
  readonly announceSignOut: Effect.Effect<void>;
  /** Runs `onSignOut` each time another tab of this origin signs out. */
  readonly onSignOut: (onSignOut: () => void) => void;
};

/** The channel's name: one per origin, as the browser scopes it. */
const CHANNEL = "maia.sign-in";
const SIGNED_OUT = "signed-out";

/** A page with no channel to its other tabs: a sign-out stays in this tab. */
export const NO_PEERS: PeerTabs = {
  announceSignOut: Effect.void,
  onSignOut: () => {
    // No other tab can reach this page.
  },
};

/**
 * The origin's other tabs over the browser's `BroadcastChannel`, the one
 * place the page touches it. A browser without one, or one that refuses to
 * open it, signs out this tab alone.
 */
export const peerTabsOf = (open: OpenTabChannel | undefined): PeerTabs => {
  if (open === undefined) return NO_PEERS;
  const opened = Effect.runSync(
    Effect.option(Effect.try(() => new open(CHANNEL))),
  );
  if (Option.isNone(opened)) return NO_PEERS;
  const channel = opened.value;
  return {
    announceSignOut: Effect.ignore(
      Effect.try(() => {
        channel.postMessage(SIGNED_OUT);
      }),
    ),
    onSignOut: (onSignOut) => {
      channel.addEventListener("message", (event) => {
        if (event.data === SIGNED_OUT) onSignOut();
      });
    },
  };
};
