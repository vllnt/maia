/**
 * TEST INFRASTRUCTURE. The lines the iOS job log may carry about the relay and
 * about a turn that never reached the renderer. The log is public, so each
 * line draws on a closed set of fields and none carries free text: a word
 * from a fixed list, a number, or a name that passes a strict pattern and
 * reads `other` otherwise. A Node's message, a header, a query or an id never
 * reaches a line.
 */

const PREFIX = "maestro-node.mjs:";
const MAX_NUMBER = 999_999_999;

export type TurnState =
  "accepted" | "completed" | "failed" | "none" | "started" | "unknown";

/** The part of a Session event the report reads. */
export type TurnEvent = {
  readonly eventType: string;
  readonly payload: {
    readonly failure?: { readonly code: string };
    readonly reason?: string;
    readonly turnId: string;
  };
  readonly recordedAt: string;
};

/** A span in which a renderer's event stream was open, in epoch milliseconds. */
export type StreamSpan = {
  readonly closedAt?: number;
  readonly openedAt: number;
};

/** One response that was not a 2xx, or one request the Node did not answer. */
export type RelayFailure = {
  readonly method: string;
  readonly ms: number;
  readonly outcome: string;
  readonly path: string;
};

const METHODS = new Set([
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
]);
const PATH_PATTERN = /^\/api\/v1\/[a-z0-9/-]{0,60}$/u;
const NAME_PATTERN = /^[A-Za-z][A-Za-z_]{1,47}$/u;
const STATUS_PATTERN = /^[1-5]\d\d$/u;

const count = (value: number) =>
  Number.isFinite(value)
    ? String(Math.min(MAX_NUMBER, Math.max(0, Math.round(value))))
    : "-";

const between = (from: number | undefined, to: number | undefined) =>
  from === undefined || to === undefined ? "-" : count(to - from);

const millis = (stamp: string) => {
  const value = Date.parse(stamp);
  return Number.isNaN(value) ? undefined : value;
};

/** Method, path without its query and outcome of one failure, each from its closed set. */
export const relayFailureLine = (failure: RelayFailure) => {
  const method = METHODS.has(failure.method) ? failure.method : "OTHER";
  const [bare = ""] = failure.path.split(/[?#]/u);
  const path = PATH_PATTERN.test(bare) ? bare : "/other";
  const outcome =
    STATUS_PATTERN.test(failure.outcome) || NAME_PATTERN.test(failure.outcome)
      ? failure.outcome
      : "other";
  return `${PREFIX} relay failure method=${method} path=${path} outcome=${outcome} ms=${count(failure.ms)}`;
};

type Timeline = {
  acceptedAt?: number;
  endedAt?: number;
  error: string;
  startedAt?: number;
  state: TurnState;
};

const errorName = (name: string | undefined) =>
  name !== undefined && /^[a-z][a-z_]{1,47}$/u.test(name) ? name : "other";

const apply = (timeline: Timeline, event: TurnEvent) => {
  const at = millis(event.recordedAt);
  switch (event.eventType) {
    case "turn.started":
      timeline.startedAt = at;
      timeline.state = "started";
      break;

    case "turn.completed":
      timeline.endedAt = at;
      timeline.state = "completed";
      break;

    case "turn.failed":
      timeline.endedAt = at;
      timeline.error = errorName(
        event.payload.failure?.code ?? event.payload.reason,
      );
      timeline.state = "failed";
      break;

    default:
      break;
  }
};

/** The Session's turns in the order the Node accepted them: the first is turn 1. */
const timelinesOf = (events: readonly TurnEvent[]) => {
  const turns = new Map<string, Timeline>();
  events.forEach((event) => {
    if (event.eventType === "turn.queued") {
      if (!turns.has(event.payload.turnId))
        turns.set(event.payload.turnId, {
          acceptedAt: millis(event.recordedAt),
          error: "none",
          state: "accepted",
        });
      return;
    }
    const timeline = turns.get(event.payload.turnId);
    if (timeline !== undefined) apply(timeline, event);
  });
  return [...turns.values()];
};

const streamState = (spans: readonly StreamSpan[], at: number | undefined) => {
  if (at === undefined) return "unknown";
  return spans.some(
    ({ closedAt, openedAt }) =>
      openedAt <= at && (closedAt === undefined || at <= closedAt),
  )
    ? "open"
    : "closed";
};

export type LostTurnInput = {
  /** Turns the renderer acknowledged. */
  readonly acked: ReadonlySet<number>;
  /** The Node's events for the Session; absent when the Node did not answer. */
  readonly events?: readonly TurnEvent[];
  readonly expectedTurns: number;
  /** True at the end of the run, when a turn never sent counts as lost too. */
  readonly final: boolean;
  /** A turn this much younger than `now` is not yet lost. */
  readonly minimumAgeMs: number;
  readonly now: number;
  /** When the relay saw each turn's reply frame, by turn. */
  readonly seenAt: ReadonlyMap<number, number>;
  readonly streams: readonly StreamSpan[];
};

type LostFields = {
  readonly error?: string;
  readonly state: TurnState;
  readonly stream?: string;
  readonly toEnd?: string;
  readonly toFrame?: string;
  readonly toStarted?: string;
};

const lostLine = (turn: number, fields: LostFields) =>
  `${PREFIX} lost turn=${String(turn)} state=${fields.state} error=${fields.error ?? "none"} to_started_ms=${fields.toStarted ?? "-"} to_end_ms=${fields.toEnd ?? "-"} to_frame_ms=${fields.toFrame ?? "-"} stream=${fields.stream ?? "unknown"}`;

const lostTurnLine = (
  turn: number,
  timeline: Timeline | undefined,
  input: LostTurnInput,
) => {
  if (input.events === undefined) return lostLine(turn, { state: "unknown" });
  if (timeline === undefined) return lostLine(turn, { state: "none" });
  const seen = input.seenAt.get(turn);
  return lostLine(turn, {
    error: timeline.error,
    state: timeline.state,
    stream: streamState(
      input.streams,
      timeline.endedAt ?? timeline.startedAt ?? timeline.acceptedAt,
    ),
    toEnd: between(timeline.startedAt, timeline.endedAt),
    toFrame: between(timeline.endedAt, seen),
    toStarted: between(timeline.acceptedAt, timeline.startedAt),
  });
};

/**
 * One line per turn the renderer never acknowledged: its index, the last state
 * the Node reached, the error code if the turn failed, the milliseconds
 * between the steps, and whether an event stream was open when the turn ended.
 */
export const lostTurnLines = (input: LostTurnInput): string[] => {
  if (input.events === undefined && !input.final)
    return [`${PREFIX} turns state=unknown`];
  const timelines = input.events === undefined ? [] : timelinesOf(input.events);
  return Array.from(
    { length: Math.max(0, input.expectedTurns) },
    (_, index) => {
      const turn = index + 1;
      const timeline = timelines[index];
      const young =
        !input.final &&
        (timeline?.acceptedAt === undefined ||
          input.now - timeline.acceptedAt < input.minimumAgeMs);
      return input.acked.has(turn) || young
        ? []
        : [lostTurnLine(turn, timeline, input)];
    },
  ).flat();
};
