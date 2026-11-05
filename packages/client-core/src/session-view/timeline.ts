import type { SessionEvent, Turn } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type CockpitClient,
  type CockpitError,
  read,
} from "../cockpit/index.js";

/** One turn as the focused detail shows it. */
export type TimelineTurn = {
  readonly failureReason?: string;
  readonly inputText: string;
  /** The final reply; streamed items come from the live attach view. */
  readonly responseText?: string;
  readonly revision: string;
  readonly state: Turn["state"];
  readonly turnId: string;
  readonly updatedAt: string;
};

/**
 * Where a Session's turns come from. `final-text` reads turn IDs from
 * `session.events.list` and each settled reply from `turn.show`; it keeps
 * each turn's prompt, state and revision, which interrupt binds to. The
 * live item stream (`session.attach`) adds the items beside it.
 */
export type TimelineSource = {
  readonly kind: "final-text";
  readonly load: (
    sessionId: string,
  ) => Effect.Effect<TimelineLoad, CockpitError>;
};

/**
 * The recent turns and, when the Node pruned older events, the oldest cursor
 * it still holds. The detail has no older-page load, so the read from cursor 0
 * is the one place a hole can show.
 */
export type TimelineLoad = {
  readonly prunedBefore?: string;
  readonly turns: readonly TimelineTurn[];
};

/** The most recent turns a detail shows; older ones stay on the Node. */
export const MAX_TIMELINE_TURNS = 20;
/** Events read from the head; three protocol pages of 32. */
const EVENT_WINDOW = 96;
const EVENT_PAGE = 32;

const turnIdOf = (event: SessionEvent): string | undefined =>
  event.eventType.startsWith("turn.") && "turnId" in event.payload
    ? event.payload.turnId
    : undefined;

type EventPage = {
  readonly head: bigint;
  readonly items: readonly SessionEvent[];
  readonly next?: string;
  /** Set when a prune removed events after the cursor. Resume from `next`; with none, from the last item's cursor. On an empty page keep the cursor you sent, and use "0" if you have none. Never resume from this marker. */
  readonly oldest?: string;
};

const eventPage = (client: CockpitClient, sessionId: string, after: string) =>
  read("session.events.list", (options) =>
    client.listSessionEvents(
      { afterSessionCursor: after, limit: EVENT_PAGE, sessionId },
      options,
    ),
  ).pipe(
    Effect.map((result): EventPage => ({
      head: BigInt(result.headSessionCursor),
      items: result.items,
      ...(result.nextSessionCursor === undefined
        ? {}
        : { next: result.nextSessionCursor }),
      ...(result.oldestRetainedCursor === undefined
        ? {}
        : { oldest: result.oldestRetainedCursor }),
    })),
  );

/** Reads the last `EVENT_WINDOW` events, never the whole history. */
const recentEvents = (
  client: CockpitClient,
  sessionId: string,
): Effect.Effect<
  { readonly events: readonly SessionEvent[]; readonly oldest?: string },
  CockpitError
> =>
  Effect.gen(function* () {
    const probe = yield* eventPage(client, sessionId, "0");
    const from = probe.head - BigInt(EVENT_WINDOW);
    const collect = (
      after: string,
      seen: readonly SessionEvent[],
    ): Effect.Effect<readonly SessionEvent[], CockpitError> =>
      Effect.flatMap(eventPage(client, sessionId, after), (page) =>
        page.next === undefined || page.items.length === 0
          ? Effect.succeed([...seen, ...page.items])
          : collect(page.next, [...seen, ...page.items]),
      );
    const events =
      from <= 0n ? yield* collect("0", []) : yield* collect(String(from), []);
    return {
      events,
      ...(probe.oldest === undefined ? {} : { oldest: probe.oldest }),
    };
  });

const toTimeline = (turn: Turn): TimelineTurn => ({
  ...("failureReason" in turn ? { failureReason: turn.failureReason } : {}),
  inputText: turn.input.text,
  ...("responseText" in turn ? { responseText: turn.responseText } : {}),
  revision: turn.revision,
  state: turn.state,
  turnId: turn.id,
  updatedAt: turn.updatedAt,
});

/** The final-text source over `session.events.list` and `turn.show`. */
export const finalTextTimeline = (client: CockpitClient): TimelineSource => ({
  kind: "final-text",
  load: (sessionId) =>
    recentEvents(client, sessionId).pipe(
      Effect.flatMap(({ events, oldest }) =>
        Effect.forEach(
          [...new Set(events.flatMap((event) => turnIdOf(event) ?? []))].slice(
            -MAX_TIMELINE_TURNS,
          ),
          (turnId) =>
            read("turn.show", (options) =>
              client.showTurn({ turnId }, options),
            ).pipe(Effect.map((result) => toTimeline(result.turn))),
          { concurrency: 4 },
        ).pipe(
          Effect.map((turns) => ({
            ...(oldest === undefined ? {} : { prunedBefore: oldest }),
            turns,
          })),
        ),
      ),
    ),
});
