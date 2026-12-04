import type {
  ApprovalListResult,
  SessionEventsListResult,
  TurnShowResult,
} from "@maiaos/protocol";
import { Duration, Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  ChildWakeDatabaseOperations,
  ChildWakeEvent,
  RemoteChildWakeEvent,
  RemoteChildWatch,
} from "../storage/index.js";

/**
 * What the parent's Node reads of a child on another Node, through that
 * Node's own operations, as the person whose ssh reaches it (D-236 amended:
 * a read, never a change).
 */
export type RemoteChildReader = {
  /** The child's pending questions and approvals. */
  readonly approvals: (
    node: string,
    childSessionId: string,
  ) => Effect.Effect<ApprovalListResult, NodeRuntimeError>;
  /** One page of the child's events after `afterSessionCursor`. */
  readonly events: (
    node: string,
    input: { readonly afterSessionCursor: string; readonly sessionId: string },
  ) => Effect.Effect<SessionEventsListResult, NodeRuntimeError>;
  /** One ended turn of the child, with its result. */
  readonly turn: (
    node: string,
    turnId: string,
  ) => Effect.Effect<TurnShowResult, NodeRuntimeError>;
};

/** The most bytes of a child's result or request a wake carries; a longer one ends in `…`. */
export const MAX_REMOTE_CHILD_DETAIL_BYTES = 2000;

/** A UTF-8 byte that continues a character (binary 10xxxxxx) rather than starting one. */
const continues = (byte = 0): boolean => byte >= 128 && byte < 192;

/** `text` within the bound, cut before a whole character. */
export const remoteChildDetail = (text: string): string => {
  const bytes = Buffer.from(text);
  if (bytes.byteLength <= MAX_REMOTE_CHILD_DETAIL_BYTES) return text;
  const limit = MAX_REMOTE_CHILD_DETAIL_BYTES - Buffer.byteLength("…");
  const end =
    [0, 1, 2, 3]
      .map((back) => limit - back)
      .find((at) => !continues(bytes[at])) ?? limit;
  return `${bytes.subarray(0, end).toString("utf8")}…`;
};

/** What an ended turn reports: its result, or why it failed. */
const turnDetail = (shown: TurnShowResult): string => {
  const { turn } = shown;
  if (turn.state === "completed") return turn.responseText;
  return "failureReason" in turn ? `Failure: ${turn.failureReason}` : "";
};

/** How often the parent's Node reads its children on other Nodes. */
export const REMOTE_CHILD_READ_INTERVAL = Duration.seconds(5);

type Item = SessionEventsListResult["items"][number];

/** The wake an ended turn of the child owes its parent, if the event ends one. */
const turnWakeOf = (item: Item): ChildWakeEvent | undefined => {
  if (
    item.eventType === "turn.completed" ||
    item.eventType === "turn.interrupted"
  )
    return {
      childTurnId: item.payload.turnId,
      reason: "turn",
      state: item.eventType === "turn.completed" ? "completed" : "interrupted",
    };
  if (item.eventType === "turn.failed")
    return {
      childTurnId: item.payload.turnId,
      reason: "turn",
      state:
        "state" in item.payload && item.payload.state === "outcome-unknown"
          ? "outcome-unknown"
          : "failed",
    };
  return undefined;
};

/**
 * The wakes one page of a child's events owes its parent, and the cursor the
 * next read starts after: the page's next cursor, else its last event's, else
 * the one the read sent.
 */
export const turnWakesOf = (
  page: SessionEventsListResult,
  after: string,
): { readonly cursor: string; readonly events: readonly ChildWakeEvent[] } => ({
  cursor: page.nextSessionCursor ?? page.items.at(-1)?.sessionCursor ?? after,
  events: page.items.flatMap((item) => {
    const wake = turnWakeOf(item);
    return wake === undefined ? [] : [wake];
  }),
});

/**
 * The wakes a child's pending questions and approvals owe its parent, each
 * with the text a person reads; each one wakes the parent once.
 */
export const requestWakesOf = (
  list: ApprovalListResult,
): readonly RemoteChildWakeEvent[] =>
  list.items
    .filter((approval) => approval.status === "pending")
    .map((approval) => ({
      approvalId: approval.approvalId,
      childDetail: remoteChildDetail(
        approval.questions?.map(({ question }) => question).join("\n") ??
          approval.summary,
      ),
      reason: approval.kind === "question" ? "question" : "approval",
    }));

/** Each ended turn's wake, with the result the child's Node reports for it. */
const withResults = (
  services: RemoteWakeServices,
  node: string,
  events: readonly ChildWakeEvent[],
) =>
  Effect.forEach(
    events,
    (event): Effect.Effect<RemoteChildWakeEvent, NodeRuntimeError> =>
      event.reason === "turn"
        ? Effect.map(
            services.reader.turn(node, event.childTurnId),
            (shown): RemoteChildWakeEvent => ({
              ...event,
              childDetail: remoteChildDetail(turnDetail(shown)),
            }),
          )
        : Effect.succeed(event),
  );

type RemoteWakeServices = {
  readonly database: Pick<
    ChildWakeDatabaseOperations,
    "listRemoteChildWatches" | "recordRemoteChildRead"
  >;
  readonly reader: RemoteChildReader;
};

/** Reads one child on another Node and records what it owes its parent; returns the wakes it found. */
const readChild = (services: RemoteWakeServices, watch: RemoteChildWatch) =>
  Effect.gen(function* () {
    const { childSessionId, cursor, node } = watch;
    const page = yield* services.reader.events(node, {
      afterSessionCursor: cursor,
      sessionId: childSessionId,
    });
    const requests = yield* services.reader.approvals(node, childSessionId);
    const turns = turnWakesOf(page, cursor);
    const events = [
      ...(yield* withResults(services, node, turns.events)),
      ...requestWakesOf(requests),
    ];
    yield* services.database.recordRemoteChildRead({
      cursor: turns.cursor,
      events,
      watch,
    });
    return events.length;
  }).pipe(
    Effect.catch((error: NodeRuntimeError) =>
      Effect.logWarning(
        "maia.node.remote_child_read_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["node", watch.node],
        ]),
      ).pipe(Effect.as(0)),
    ),
  );

/**
 * One read of every watched child on another Node. A Node that does not
 * answer keeps its children's cursors, so the next read finds what this one
 * missed. Returns the count of wakes the read found.
 */
export const readRemoteChildren = Effect.fn("ParentWake.readRemoteChildren")(
  function* (services: RemoteWakeServices) {
    const watches = yield* services.database.listRemoteChildWatches();
    const found = yield* Effect.forEach(watches, (watch) =>
      readChild(services, watch),
    );
    return found.reduce((sum, count) => sum + count, 0);
  },
);

/**
 * Reads the watched children on other Nodes every interval for the life of
 * the caller's scope (row 15), and nudges the parent-wake sender after a
 * read that found a wake. The log records a failed read, and the next read retries.
 */
export const startRemoteChildWakes = (
  services: RemoteWakeServices,
  nudge: Effect.Effect<void>,
): Effect.Effect<never> =>
  Effect.forever(
    readRemoteChildren(services).pipe(
      Effect.flatMap((found) => (found > 0 ? nudge : Effect.void)),
      Effect.catch((error: NodeRuntimeError) =>
        Effect.logWarning(
          "maia.node.remote_child_read_failed",
          new Map<string, unknown>([["code", error.code]]),
        ),
      ),
      Effect.andThen(Effect.sleep(REMOTE_CHILD_READ_INTERVAL)),
    ),
  );
