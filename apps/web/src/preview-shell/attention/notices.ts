import { Effect, Layer, Option, Ref } from "effect";

import { browserStoreLayer } from "../../browser-store";
import { STATE_WORDS } from "../../words";

import {
  type Change,
  type ChangeKind,
  changesSince,
  marksOf,
  type Seen,
  type Watched,
} from "./changes";
import {
  browserNotifier,
  type Notice,
  Notifier,
  readNotifyOn,
} from "./notifier";

/** The changes an OS notification tells: waiting on you, failed, finished. Replies wait for the recap. */
const NOTIFIED: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
  "failed",
  "finished",
  "waiting",
]);

/** The cap on notices per snapshot, so a burst never floods the screen. */
export const NOTICE_LIMIT = 3;

const WORDS: Readonly<Record<ChangeKind, string>> = {
  failed: STATE_WORDS.failed,
  finished: "Finished",
  replied: "Replied",
  waiting: "Waits on you",
};

/** What a notice says about one change: the Session, what happened, and a tag per Session. */
export const noticeOf = ({ kind, watched: { session } }: Change): Notice => ({
  body:
    kind === "waiting" && session.question !== undefined
      ? `${WORDS[kind]}: ${session.question}`
      : WORDS[kind],
  tag: `maia-session-${session.id}`,
  title: session.title,
});

/**
 * Tells the person what changed since the last snapshot, as OS
 * notifications, when they turned notifications on in this browser,
 * the browser allows them, and the tab is out of sight. The first snapshot
 * sets the baseline and tells nothing. A click on a notice opens its
 * Session (`open`).
 */
export const notifyChanges = (
  last: Ref.Ref<Option.Option<Seen>>,
  watched: readonly Watched[],
  open: (watched: Watched) => void,
) =>
  Effect.gen(function* () {
    const previous = yield* Ref.getAndSet(last, Option.some(marksOf(watched)));
    if (Option.isNone(previous)) return;
    const before = previous.value;
    const changes = changesSince(before, watched).filter(({ kind }) =>
      NOTIFIED.has(kind),
    );
    if (changes.length === 0 || !(yield* readNotifyOn)) return;
    const notifier = yield* Notifier;
    if ((yield* notifier.permission) !== "granted") return;
    if (!(yield* notifier.away)) return;
    yield* Effect.forEach(
      changes.slice(0, NOTICE_LIMIT),
      (change) =>
        notifier.show(noticeOf(change), () => {
          open(change.watched);
        }),
      { discard: true },
    );
  });

/** The browser services every attention program runs on: the tab, its notifications and this browser's store. */
export const attentionLayer = Layer.merge(browserNotifier, browserStoreLayer);
