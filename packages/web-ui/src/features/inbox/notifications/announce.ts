import { useEffect, useMemo } from "react";

import type { Approval } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { BrowserNotifications, launchBrowser } from "./browser.js";

/** Takes the requests one read listed and shows a notification for each the panel had not seen. */
export type Announcer = (
  listed: readonly Approval[],
  onOpen: (approval: Approval) => void,
) => Effect.Effect<void, never, BrowserNotifications>;

type Seen = {
  readonly ids: ReadonlySet<string>;
  /** Whether a read has listed requests yet. */
  readonly seeded: boolean;
};

const NOTHING_SEEN: Seen = { ids: new Set(), seeded: false };

/**
 * An announcer that remembers the identifiers it has read. Its first read
 * seeds that memory and notifies of nothing: those requests were waiting
 * before the panel looked, so they are not new. After it, a request notifies
 * once, at the first read that lists it. A request that leaves the list and
 * comes back does not notify again, and neither does one that arrived while
 * the browser did not allow notifications: a person who allows them later
 * hears of the next request, not of the ones they could already read.
 */
export const makeAnnouncer: Effect.Effect<Announcer> = Effect.gen(function* () {
  const seen = yield* Ref.make(NOTHING_SEEN);
  return (listed, onOpen) =>
    Ref.modify(
      seen,
      ({ ids, seeded }): readonly [readonly Approval[], Seen] => [
        seeded ? listed.filter(({ approvalId }) => !ids.has(approvalId)) : [],
        {
          ids: new Set([...ids, ...listed.map(({ approvalId }) => approvalId)]),
          seeded: true,
        },
      ],
    ).pipe(
      Effect.flatMap((fresh) =>
        Effect.forEach(
          fresh,
          (approval) =>
            Effect.flatMap(Effect.service(BrowserNotifications), (browser) =>
              browser.show(approval.approvalId, () => {
                onOpen(approval);
              }),
            ),
          { discard: true },
        ),
      ),
    );
});

/**
 * Shows a notification for each new request of `listed`, what the latest read
 * of the Node listed, while the component stays mounted. Nothing listed yet
 * (`undefined`: loading, or a read that failed) changes nothing. `onOpen` runs
 * when a person clicks a notification, with its request.
 */
export const useAnnounce = (
  listed: readonly Approval[] | undefined,
  onOpen: (approval: Approval) => void,
): void => {
  const announce = useMemo(() => Effect.runSync(makeAnnouncer), []);
  useEffect(
    () =>
      listed === undefined
        ? undefined
        : launchBrowser(announce(listed, onOpen)),
    [announce, listed, onOpen],
  );
};
