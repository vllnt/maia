import {
  type EventsWatchFrame,
  eventsWatchFrameSchema,
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
} from "@maiaos/protocol";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import type { MaiaClientError } from "../request/index.js";
import {
  decodeSubscriptionFrame,
  type RESNAPSHOT,
  type Resumable,
  type ResumeStep,
  resumeStream,
} from "../stream/effect.js";

import {
  FLEET_ASK_DEADLINE_MS,
  FLEET_EVENT_KINDS,
  type FleetGapReason,
  type FleetNode,
  type FleetStreamItem,
  type FleetSubscribe,
} from "./item.js";

const DEADLINE = Duration.millis(FLEET_ASK_DEADLINE_MS);
const RETRY_AFTER = Duration.seconds(2);

/** A reset with one of these reasons means the journal began a new sequence. */
const JOURNAL_REPLACED: ReadonlySet<FleetGapReason> = new Set([
  "epoch_changed",
  "position_ahead",
]);

/** What the stream knows of one Node between subscriptions. */
type Seen = {
  /** Where the next subscription resumes; none starts at the oldest retained event. */
  readonly cursor: Option.Option<string>;
  /** The highest sequence handed on; an event at or below it replays one. */
  readonly highWater: bigint;
  /** The last state announced; `unseen` before the first. */
  readonly state: "live" | "unknown" | "unseen";
};

/** The mark for a Node that sent no frame for the deadline. */
const SILENT = { kind: "silent" } as const;

type Tick = EventsWatchFrame | typeof RESNAPSHOT | typeof SILENT;

/** The items to yield and what the stream knows afterwards. */
type Move = readonly [readonly FleetStreamItem[], Seen];

const subscribeMessage = (
  messageId: string,
  since: string | undefined,
): FleetSubscribe => ({
  kind: "subscribe",
  messageId,
  operationId: "events.watch",
  parameters: {
    kinds: FLEET_EVENT_KINDS,
    ...(since === undefined ? {} : { since }),
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
});

/** Every frame but the snapshot moves the cursor; a gap or reset frame names where to continue. */
const step = (frame: EventsWatchFrame): ResumeStep => {
  if (frame.kind === "error") return { error: frame.data.error, kind: "error" };
  if (frame.kind === "snapshot") return { kind: "frame" };
  return { cursor: frame.data.next, kind: "frame" };
};

const gapOf = (node: string, reason: FleetGapReason): FleetStreamItem => ({
  kind: "gap",
  node,
  reason,
});

/** Announces a state when it changes. */
const becomes = (
  node: string,
  current: Seen,
  state: "live" | "unknown",
): readonly FleetStreamItem[] =>
  current.state === state ? [] : [{ kind: "node", node, state }];

const highestOf = (events: readonly { readonly seq: string }[], from: bigint) =>
  events.reduce(
    (high, { seq }) => (BigInt(seq) > high ? BigInt(seq) : high),
    from,
  );

type EventsFrame = Extract<EventsWatchFrame, { readonly kind: "event" }>;
type BoundaryFrame = Extract<
  EventsWatchFrame,
  { readonly kind: "gap" | "reset" }
>;

/** The page's events above the high-water mark. */
const applyEvents = (
  node: string,
  current: Seen,
  { events, next }: EventsFrame["data"],
): Move => {
  const fresh = events.filter(({ seq }) => BigInt(seq) > current.highWater);
  return [
    fresh.map((event) => ({ event, kind: "event" as const, node })),
    {
      ...current,
      cursor: Option.some(next),
      highWater: highestOf(fresh, current.highWater),
    },
  ];
};

/** A gap or reset: the Node names where to continue, and a replaced journal starts its sequence over. */
const applyBoundary = (
  node: string,
  current: Seen,
  { next, reason }: BoundaryFrame["data"],
): Move => [
  [gapOf(node, reason)],
  {
    ...current,
    cursor: Option.some(next),
    highWater: JOURNAL_REPLACED.has(reason) ? 0n : current.highWater,
  },
];

const applyContent = (
  node: string,
  current: Seen,
  frame: EventsWatchFrame,
): Move => {
  switch (frame.kind) {
    case "event":
      return applyEvents(node, current, frame.data);

    case "gap":
    case "reset":
      return applyBoundary(node, current, frame.data);

    case "heartbeat":
      return [[], { ...current, cursor: Option.some(frame.data.next) }];

    case "snapshot":
    case "error":
      return [[], current];
  }
};

/** Any frame shows the Node alive. */
const applyFrame = (
  node: string,
  current: Seen,
  frame: EventsWatchFrame,
): Move => {
  const [items, next] = applyContent(node, current, frame);
  return [
    [...becomes(node, current, "live"), ...items],
    { ...next, state: "live" },
  ];
};

const applyTick = (node: string, current: Seen, tick: Tick): Move => {
  if (tick.kind === "silent")
    return [
      becomes(node, current, "unknown"),
      { ...current, state: "unknown" },
    ];
  if (tick.kind === "resnapshot")
    return [[gapOf(node, "restarted")], { ...current, cursor: Option.none() }];
  return applyFrame(node, current, tick);
};

/**
 * A subscription failed. A refusal from the Node means it no longer knows the
 * cursor: the next subscription starts at the oldest retained event, the stream
 * forgets what it handed on, and the gap says events may repeat or be missing.
 */
const applyFailure = (
  node: string,
  current: Seen,
  error: MaiaClientError,
): Move => {
  const refused = error.code === "remote_error";
  return [
    [
      ...becomes(node, current, "unknown"),
      ...(refused && Option.isSome(current.cursor)
        ? [gapOf(node, "restarted")]
        : []),
    ],
    {
      cursor: refused ? Option.none() : current.cursor,
      highWater: refused ? 0n : current.highWater,
      state: "unknown",
    },
  ];
};

/**
 * One subscription's ticks, with a `SILENT` mark after the deadline passes
 * without a frame. The count starts where the relay hands a frame over, so a
 * slow consumer never looks like a quiet Node. The first deadline starts at
 * the subscription, so a Node that never answers shows `unknown` too.
 */
const withDeadline = (
  relay: FleetNode["relay"],
  ticksOf: (relay: FleetNode["relay"]) => Stream.Stream<Tick, MaiaClientError>,
) =>
  Effect.map(Queue.unbounded<true>(), (arrivals) => {
    Queue.offerUnsafe(arrivals, true);
    const counted: FleetNode["relay"] = (subscribe, onEvent) =>
      relay(subscribe, (event) => {
        if (event.kind === "frame") Queue.offerUnsafe(arrivals, true);
        onEvent(event);
      });
    return Stream.merge(
      ticksOf(counted),
      Stream.fromQueue(arrivals).pipe(
        Stream.debounce(DEADLINE),
        Stream.map((): Tick => SILENT),
      ),
      { haltStrategy: "left" },
    );
  });

const resumableOf = (
  relay: FleetNode["relay"],
  options: {
    readonly after: Option.Option<string>;
    readonly nextId: (prefix: "request") => Effect.Effect<string>;
  },
): Resumable<FleetSubscribe, EventsWatchFrame> => ({
  ...Option.match(options.after, {
    onNone: () => ({}),
    onSome: (after) => ({ after }),
  }),
  decode: (text, messageId) =>
    decodeSubscriptionFrame(eventsWatchFrameSchema, text, messageId),
  nextId: options.nextId,
  relay,
  step,
  subscribe: subscribeMessage,
  terminal: (frame) => frame.terminal,
});

/** One subscription's items, from the cursor the Node last gave. */
const connect = (
  { node, relay }: FleetNode,
  nextId: (prefix: "request") => Effect.Effect<string>,
  seen: Ref.Ref<Seen>,
): Stream.Stream<FleetStreamItem, MaiaClientError> =>
  Stream.unwrap(
    Effect.flatMap(Ref.get(seen), ({ cursor }) =>
      Effect.map(
        withDeadline(relay, (counted) =>
          resumeStream(resumableOf(counted, { after: cursor, nextId })),
        ),
        (ticks) =>
          ticks.pipe(
            Stream.mapEffect((tick) =>
              Ref.modify(seen, (current) => applyTick(node, current, tick)),
            ),
            Stream.flattenIterable,
          ),
      ),
    ),
  );

const pause = (duration: Duration.Duration) =>
  Stream.drain(Stream.fromEffect(Effect.sleep(duration)));

/** What a failed subscription yields: its state, then a pause before the next try. */
const afterFailure = (
  node: string,
  seen: Ref.Ref<Seen>,
  error: MaiaClientError,
) =>
  Stream.concat(
    Stream.flattenIterable(
      Stream.fromEffect(
        Ref.modify(seen, (current) => applyFailure(node, current, error)),
      ),
    ),
    pause(RETRY_AFTER),
  );

/** One Node's items. A failed subscription shows `unknown`, and the Node gets asked again from the tracked cursor. */
const watchNode = (
  fleetNode: FleetNode,
  nextId: (prefix: "request") => Effect.Effect<string>,
): Stream.Stream<FleetStreamItem> =>
  Stream.unwrap(
    Effect.map(
      Ref.make<Seen>({
        cursor: Option.none(),
        highWater: 0n,
        state: "unseen",
      }),
      (seen) => {
        const loop: Stream.Stream<FleetStreamItem> = connect(
          fleetNode,
          nextId,
          seen,
        ).pipe(
          Stream.catch((error) => afterFailure(fleetNode.node, seen, error)),
          Stream.concat(Stream.suspend(() => loop)),
        );
        return loop;
      },
    ),
  );

/**
 * The events of every Node, merged as they arrive; one Node's order holds. Each
 * Node is one `events.watch` subscription over its own relay, resumed from its
 * last cursor. An event at or below the highest sequence already handed on
 * replays one and gets dropped. A Node that sends no frame for the deadline,
 * fails to subscribe or refuses its cursor shows `unknown` and never ends the
 * stream; its next frame shows it `live` again. Retention that outran the
 * stream, a replaced journal and a restart from the oldest retained event
 * yield a `gap`.
 */
export const watchFleetEventsStream = (
  nodes: readonly FleetNode[],
  options: { readonly nextId: (prefix: "request") => Effect.Effect<string> },
): Stream.Stream<FleetStreamItem> =>
  Stream.mergeAll(
    nodes.map((node) => watchNode(node, options.nextId)),
    { concurrency: "unbounded" },
  );
