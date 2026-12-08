import { type Duration, Effect, Layer, Ref, Schedule, Stream } from "effect";

import { browserStoreLayer } from "../../browser-store";

import { browserNotifier, Notifier, readNotifyOn } from "./notifier";

import type { AttentionItem } from "..";

/** The cap on notices per snapshot, so a burst never floods the screen. */
export const NOTICE_LIMIT = 3;

export type AttentionSnapshot = {
  readonly hosts: readonly AttentionItem[];
  readonly sessions?: {
    readonly items: readonly AttentionItem[];
    readonly nodeKey: string;
  };
  readonly signedOut?: boolean;
};

export const attentionCountOf = ({ hosts, sessions }: AttentionSnapshot) =>
  hosts.length + (sessions?.items.length ?? 0);

const addedTo = (
  before: readonly AttentionItem[],
  next: readonly AttentionItem[],
) => {
  const seen = new Set(before.map(({ id }) => id));
  return next.filter(({ id }) => !seen.has(id));
};

type NewNotice = { readonly item: AttentionItem; readonly nodeKey?: string };

const changesOf = (
  previous: AttentionSnapshot,
  snapshot: AttentionSnapshot,
) => {
  const changes: NewNotice[] = addedTo(previous.hosts, snapshot.hosts).map(
    (item) => ({ item }),
  );
  const { sessions } = snapshot;
  if (
    sessions !== undefined &&
    previous.sessions?.nodeKey === sessions.nodeKey
  ) {
    changes.push(
      ...addedTo(previous.sessions.items, sessions.items).map((item) => ({
        item,
        nodeKey: sessions.nodeKey,
      })),
    );
  }
  return changes
    .toSorted((left, right) => right.item.at - left.item.at)
    .slice(0, NOTICE_LIMIT);
};

/** Show new Node items while the tab is away. The first Inbox read on each connection is a quiet baseline. */
export const notifyChanges = (
  last: Ref.Ref<AttentionSnapshot>,
  snapshot: AttentionSnapshot,
  open: (item: AttentionItem, nodeKey?: string) => void,
) =>
  Effect.gen(function* () {
    if (snapshot.signedOut === true) {
      yield* Ref.set(last, { hosts: [] });
      return;
    }
    const previous = yield* Ref.getAndUpdate(last, (value) => ({
      ...value,
      ...snapshot,
    }));
    const changes = changesOf(previous, snapshot);
    if (changes.length === 0 || !(yield* readNotifyOn)) return;
    const notifier = yield* Notifier;
    if ((yield* notifier.permission) !== "granted") return;
    if (!(yield* notifier.away)) return;
    yield* Effect.forEach(
      changes,
      ({ item, nodeKey }) =>
        notifier.show(item, () => {
          open(item, nodeKey);
        }),
      { discard: true },
    );
  });

/** The browser services every attention program runs on. */
export const attentionLayer = Layer.merge(browserNotifier, browserStoreLayer);

/** Opted-in hidden tabs can still read polled Nodes; other hidden tabs send no polling requests of their own. */
export const backgroundNotificationWake = (every: Duration.Input) =>
  Stream.fromSchedule(Schedule.spaced(every)).pipe(
    Stream.filterEffect(() =>
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        return (
          (yield* notifier.hidden) &&
          (yield* readNotifyOn) &&
          (yield* notifier.permission) === "granted"
        );
      }).pipe(Effect.provide(attentionLayer)),
    ),
  );
