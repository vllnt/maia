import { it } from "@effect/vitest";
import type { TurnSendResult } from "@maiaos/protocol";
import { SESSION_ROLE_DENIED_ERROR_CODE } from "@maiaos/protocol";
import { Effect, Option } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import type { TurnRequestServices } from "../../session/turn/application/index.js";

import { makePrWake } from "./github-watch.js";

const RECORDED_AT = "2026-11-20T10:00:00.000Z";
const LINK_ID = "link_0001";

type TurnDatabase = TurnRequestServices["database"];
type Sent = Parameters<TurnDatabase["sendTurn"]>[0];

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "internal_error",
      "The unexpected path was attempted.",
    ),
  );

const sentResult = (sent: Sent): TurnSendResult => ({
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: sent.actorId,
    aggregateRevision: "2",
    commandId: sent.parameters.commandId,
    createdAt: RECORDED_AT,
    eventCursor: "2",
    method: "turn.send",
    receiptId: "receipt_wake",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_wake", type: "turn" },
    updatedAt: RECORDED_AT,
  },
  turn: {
    createdAt: RECORDED_AT,
    id: "turn_wake",
    input: sent.parameters.input,
    revision: "1",
    schemaVersion: 1,
    sessionId: sent.parameters.sessionId,
    sessionRevision: sent.parameters.expectedRevision,
    state: "queued",
    updatedAt: RECORDED_AT,
  },
});

/** A Node whose one Session is in a state, at a revision, with or without host authority; every turn it queues lands in `sent`. */
const makeNode = (session: {
  readonly containment?: "none";
  readonly revision: string;
  readonly state: "idle" | "running";
}) => {
  const sent: Sent[] = [];
  const database: TurnDatabase = {
    acknowledgeTurnInterrupt: unexpected,
    cancelTurn: unexpected,
    claimPreparedTurnInterrupt: unexpected,
    commit: unexpected,
    editTurn: unexpected,
    fenceTurnInterruptUnknown: unexpected,
    findCommand: () => Effect.succeed(Option.getOrUndefined(Option.none())),
    prepareTurnInterrupt: unexpected,
    previewProofs: makePreviewProofs(),
    promoteTurn: unexpected,
    readSessionIdentity: () =>
      Effect.succeed({ profile: "pi-rpc", runtime: "pi" } as const),
    readTurnInterrupt: unexpected,
    readTurnQueue: unexpected,
    sendTurn: (input) =>
      Effect.sync(() => {
        sent.push(input);
        return sentResult(input);
      }),
    settleTurnInterrupt: unexpected,
    showSession: () =>
      Effect.succeed({
        method: "session.show",
        session: {
          ...(session.containment === undefined
            ? {}
            : { containment: session.containment }),
          createdAt: RECORDED_AT,
          id: "session_01",
          projectId: "project_01",
          revision: session.revision,
          schemaVersion: 4,
          state: session.state,
          updatedAt: RECORDED_AT,
          workspaceId: "workspace_01",
          workspaceRevision: "1",
        },
      } as const),
    showTurn: unexpected,
  };
  const wake = makePrWake({
    database,
    pi: { interruptRunningTurn: unexpected, wakeSession: () => Effect.void },
  });
  return { sent, wake };
};

const wakeInput = () => ({
  commandIdAt: (revision: string) => `prwake_batch_${revision}`,
  linkId: LINK_ID,
  sessionId: "session_01",
  text: "A check failed.",
});

describe("waking a Session for its pull request", () => {
  it.effect(
    "sends one turn as the watcher, under the batch's command, at the Session's revision",
    () =>
      Effect.gen(function* () {
        const { sent, wake } = makeNode({ revision: "3", state: "running" });
        expect(yield* wake(wakeInput())).toBe("turn_wake");
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
          actorId: `actor_node-automation_pr-watcher_${LINK_ID}`,
          parameters: {
            commandId: "prwake_batch_3",
            expectedRevision: "3",
            input: { text: "A check failed.", type: "text" },
            sessionId: "session_01",
          },
        });
        expect(sent[0]?.actorId).not.toBe("actor_local_user");
      }),
  );

  it.effect(
    "sends to a Session that does not run, so the send's resume or start brings it back",
    () =>
      Effect.gen(function* () {
        const { sent, wake } = makeNode({ revision: "2", state: "idle" });
        yield* wake(wakeInput());
        expect(
          sent.map(({ parameters }) => parameters.expectedRevision),
        ).toEqual(["2"]);
      }),
  );

  it.effect(
    "never prompts a host-authority Session, whose prompts are the operator's alone",
    () =>
      Effect.gen(function* () {
        const { sent, wake } = makeNode({
          containment: "none",
          revision: "3",
          state: "running",
        });
        const error = yield* Effect.flip(wake(wakeInput()));
        expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
        expect(sent).toEqual([]);
      }),
  );
});
