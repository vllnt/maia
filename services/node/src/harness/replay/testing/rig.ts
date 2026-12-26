import { Deferred, Effect } from "effect";

import type {
  SessionItemSink,
  SessionStreamHub,
  SessionStreamIngest,
} from "../../../session/stream/index.js";
import type {
  WorkerApprovalOutcome,
  WorkerApprovals,
} from "../../conversation/index.js";

import { makeTrace, type Trace, type TraceEvent } from "./tape/index.js";

/** The Node's side of a run: it records what an adapter reports and holds approvals for the driver. */
export type Rig = {
  readonly answers: Map<string, Deferred.Deferred<WorkerApprovalOutcome>>;
  readonly approvals: WorkerApprovals;
  readonly streams: Pick<SessionStreamHub, "openIngest">;
  readonly trace: Trace;
};

/** The turn a Session's stream is on, which the adapter's items do not name. */
type Current = { turn: string };

const itemSink = (
  trace: Trace,
  session: string,
  current: Current,
): SessionItemSink => {
  const add = (event: string, key: string, rest: TraceEvent = {}) => {
    trace.add({
      event,
      key,
      saw: "item",
      session,
      turn: current.turn,
      ...rest,
    });
  };
  return {
    itemCompleted: ({ item, key, status }) => {
      add("completed", key, { kind: item.kind, status });
    },
    itemDelta: ({ key }) => {
      add("delta", key);
    },
    itemStarted: ({ item, key }) => {
      add("started", key, { kind: item.kind });
    },
  };
};

const ingestFor = (trace: Trace, session: string): SessionStreamIngest => {
  const current: Current = { turn: "" };
  return {
    items: itemSink(trace, session, current),
    turnCompleted: (status) => {
      trace.add({
        event: "turn-completed",
        saw: "stream",
        session,
        status,
        turn: current.turn,
      });
    },
    turnStarted: (turn) => {
      current.turn = turn;
      trace.add({ event: "turn-started", saw: "stream", session, turn });
    },
    turnSuspended: () => {
      trace.add({
        event: "turn-suspended",
        saw: "stream",
        session,
        turn: current.turn,
      });
    },
  };
};

const approvalsFor = (
  trace: Trace,
  answers: Rig["answers"],
): WorkerApprovals => ({
  ask: (request) =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<WorkerApprovalOutcome>();
      answers.set(request.turnId, answer);
      trace.add({
        kind: request.kind,
        saw: "approval",
        session: request.sessionId,
        turn: request.turnId,
      });
      return yield* Deferred.await(answer);
    }),
});

export const makeRig = (): Rig => {
  const trace = makeTrace();
  const answers: Rig["answers"] = new Map();
  return {
    answers,
    approvals: approvalsFor(trace, answers),
    streams: {
      openIngest: (session) => Effect.sync(() => ingestFor(trace, session)),
    },
    trace,
  };
};
