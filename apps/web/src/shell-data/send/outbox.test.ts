import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  listed,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";
import { entryOf } from "../../testing/session-fixtures";

import {
  changeQueued,
  deliver,
  messageTo,
  queuedText,
  type Retriable,
  tellingFailure,
} from "./outbox";

const AT = "2026-11-23T08:00:00.000Z";

const payloadOf = (sent: Sent): object =>
  Reflect.get(JSON.parse(sent.body), "payload") as object;
const methodOf = (sent: Sent): string =>
  String(Reflect.get(payloadOf(sent), "method"));
const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(payloadOf(sent), "parameters") as Record<string, unknown>;

const receipt = (commandId: unknown, method: string, target: string) => ({
  actorId: "actor_panel",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "1",
  method,
  receiptId: `receipt_${String(commandId)}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: method.startsWith("turn") ? "turn" : "session" },
  updatedAt: AT,
});

const turn = (id: string, sessionId: unknown, state: string) => ({
  createdAt: AT,
  id,
  input: { text: "x", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId,
  sessionRevision: "4",
  state,
  updatedAt: AT,
});

const BUSY = { code: "rate_limited", message: "The Node is busy." };

/** The Node's words when a steer reaches a turn that no longer runs. */
const TURN_ENDED = {
  code: "storage_conflict",
  message:
    "The turn is completed, not running: send a turn to the Session instead of steering.",
};

/** The Node's words when a send names a revision the Session left. */
const MOVED = {
  code: "storage_conflict",
  message:
    "The session revision changed before the turn was accepted: it is now 9; retry at that revision with the same command id.",
};

/**
 * A Node in memory: it answers each method from `answers`, refuses a method
 * once per entry queued with `refuse`, refuses a steer once `endTurn` ended
 * the running turn, and keeps `session.create` idempotent by command id, as
 * the real one does.
 */
const makeNode = (
  options: {
    readonly revision?: string;
    readonly running?: boolean;
    readonly stopped?: boolean;
  } = {},
) => {
  const created = new Map<string, string>();
  const refusals = new Map<
    string,
    {
      readonly error: typeof BUSY;
      readonly left: number;
      readonly nextRevision?: string;
    }
  >();
  let revision = options.revision ?? "9";
  let running = options.running === true;
  const answers: Record<string, (sent: Sent) => Response> = {
    ["session.create"]: (sent) => {
      const commandId = String(parametersOf(sent).commandId);
      const known = created.get(commandId);
      const id = known ?? `session_${String(created.size + 1)}`;
      created.set(commandId, id);
      return succeeded(sent, {
        delivery: known === undefined ? "new" : "duplicate",
        method: "session.create",
        receipt: receipt(commandId, "session.create", id),
        session: sessionRecord(id, {
          state: "idle",
          workspaceId: "workspace_main",
        }),
      });
    },
    ["session.show"]: (sent) =>
      succeeded(sent, {
        method: "session.show",
        session: sessionRecord(String(parametersOf(sent).sessionId), {
          revision,
          state: options.stopped ? "stopped" : "running",
          workspaceId: "workspace_main",
        }),
      }),
    ["session.start"]: (sent) => {
      const { commandId, sessionId } = parametersOf(sent);
      return succeeded(sent, {
        delivery: "new",
        method: "session.start",
        receipt: receipt(commandId, "session.start", String(sessionId)),
        session: sessionRecord(String(sessionId), {
          state: "starting",
          workspaceId: "workspace_main",
        }),
      });
    },
    ["turn.cancel"]: (sent) => {
      const { commandId, turnId } = parametersOf(sent);
      return succeeded(sent, {
        delivery: "new",
        method: "turn.cancel",
        outcome: "already_dispatched",
        receipt: receipt(commandId, "turn.cancel", String(turnId)),
        turn: turn(String(turnId), "session_one", "running"),
      });
    },
    ["turn.queue.edit"]: (sent) => {
      const { commandId, input, turnId } = parametersOf(sent);
      return turnId === "turn_gone"
        ? failedWith(sent, {
            code: "turn_not_queued",
            message:
              "The turn is running, not queued: its text can no longer change.",
          })
        : succeeded(sent, {
            delivery: "new",
            method: "turn.queue.edit",
            receipt: receipt(commandId, "turn.queue.edit", String(turnId)),
            turn: { ...turn(String(turnId), "session_one", "queued"), input },
          });
    },
    ["turn.queue.list"]: (sent) =>
      succeeded(sent, {
        ...(running
          ? { activeTurn: { id: "turn_live", revision: "2", state: "running" } }
          : {}),
        method: "turn.queue.list",
        queue: [],
        sessionId: parametersOf(sent).sessionId,
      }),
    ["turn.queue.promote"]: (sent) => {
      const { commandId, turnId } = parametersOf(sent);
      if (turnId === "turn_cancelled")
        return failedWith(sent, {
          code: "turn_not_queued",
          message: "The turn ended failed: it is no longer queued.",
        });
      return succeeded(sent, {
        delivery: "new",
        method: "turn.queue.promote",
        outcome: turnId === "turn_gone" ? "already_dispatched" : "promoted",
        receipt: receipt(commandId, "turn.queue.promote", String(turnId)),
        turn: turn(String(turnId), "session_one", "queued"),
      });
    },
    ["turn.send"]: (sent) => {
      const { commandId, sessionId } = parametersOf(sent);
      return succeeded(sent, {
        delivery: "new",
        method: "turn.send",
        receipt: receipt(commandId, "turn.send", "turn_one"),
        turn: turn("turn_one", sessionId, running ? "queued" : "running"),
      });
    },
    ["turn.show"]: (sent) =>
      succeeded(sent, {
        method: "turn.show",
        turn: {
          ...turn(String(parametersOf(sent).turnId), "session_one", "queued"),
          input: { text: "A long message, whole.", type: "text" },
        },
      }),
    ["turn.steer.confirm"]: (sent) => {
      if (!running) return failedWith(sent, TURN_ENDED);
      const { commandId, turnId } = parametersOf(sent);
      return succeeded(sent, {
        delivery: "new",
        method: "turn.steer.confirm",
        path: "native",
        receipt: receipt(commandId, "turn.steer.confirm", String(turnId)),
        source: turn(String(turnId), "session_one", "running"),
        turn: turn(String(turnId), "session_one", "running"),
      });
    },
    ["turn.steer.preview"]: (sent) => {
      if (!running) return failedWith(sent, TURN_ENDED);
      const { commandId, expectedRevision, input, turnId } = parametersOf(sent);
      return succeeded(sent, {
        commandId,
        expectedRevision,
        input,
        inputDigest: "a".repeat(64),
        method: "turn.steer.preview",
        path: "native",
        proof: "b".repeat(43),
        turnId,
        validUntil: "2026-11-23T08:05:00.000Z",
      });
    },
    ["workspace.list"]: (sent) =>
      listed(sent, "workspace.list", [
        {
          createdAt: AT,
          id: "workspace_main",
          kind: "local-main",
          name: "main",
          projectId: "project_one",
          revision: "1",
          schemaVersion: 1,
          state: "ready",
          updatedAt: AT,
        },
      ]),
  };
  const page = fakePage((sent) => {
    const method = methodOf(sent);
    const refusal = refusals.get(method);
    if (refusal !== undefined && refusal.left > 0) {
      refusals.set(method, { ...refusal, left: refusal.left - 1 });
      revision = refusal.nextRevision ?? revision;
      return failedWith(sent, refusal.error, 409);
    }
    const answer = answers[method];
    return answer === undefined
      ? failedWith(sent, { code: "unknown", message: `No ${method}.` }, 404)
      : answer(sent);
  });
  return {
    created,
    endTurn: () => {
      running = false;
    },
    methods: () => page.sent.map(methodOf),
    page,
    refuse: (
      method: string,
      {
        error = BUSY,
        nextRevision,
        times = 1,
      }: { error?: typeof BUSY; nextRevision?: string; times?: number } = {},
    ) => {
      refusals.set(method, { error, left: times, nextRevision });
    },
    sent: (method: string) =>
      page.sent.filter((sent) => methodOf(sent) === method).map(parametersOf),
  };
};

const runOn = <TValue, TFailure>(
  node: ReturnType<typeof makeNode>,
  program: Effect.Effect<TValue, TFailure, Connection>,
) =>
  Effect.runPromise(
    Effect.result(program).pipe(
      Effect.provide(
        Layer.succeed(Connection, makeConnection(node.page.platform)),
      ),
    ),
  );

/** The failure of a run that must fail, with its Retry. */
const failureOf = async <TValue>(
  node: ReturnType<typeof makeNode>,
  program: Effect.Effect<TValue, Retriable<TValue>, Connection>,
) => {
  const result = await runOn(node, program);
  if (result._tag !== "Failure") throw new Error("The run did not fail.");
  return result.failure;
};

const SESSION = { id: "session_one", revision: "4", state: "running" } as const;

describe("deliver", () => {
  it("says a message to a Session that does not run waits while the Node resumes it", async () => {
    const node = makeNode({ running: true, stopped: true });
    const result = await runOn(
      node,
      deliver(SESSION, { mode: "queue", text: "Go" }),
    );
    expect(result).toMatchObject({
      _tag: "Success",
      success: { delivery: "resuming", turnId: "turn_one" },
    });
    expect(node.sent("turn.send")).toHaveLength(1);
    expect(node.methods()).not.toContain("session.resume");
  });

  it("sends a message as turn.send and says the turn started", async () => {
    const node = makeNode();
    const result = await runOn(
      node,
      deliver(SESSION, { mode: "queue", text: "Fix it" }),
    );
    expect(result).toMatchObject({ _tag: "Success", success: "started" });
    expect(node.sent("turn.send")[0]).toMatchObject({
      expectedRevision: "9",
      sessionId: "session_one",
    });
  });

  it("can send at the page revision when the refresh fails", async () => {
    const node = makeNode({ revision: "4" });
    node.refuse("session.show");
    expect(
      await runOn(node, deliver(SESSION, { mode: "queue", text: "Fix it" })),
    ).toMatchObject({ _tag: "Success", success: "started" });
    expect(node.sent("turn.send")).toMatchObject([{ expectedRevision: "4" }]);
  });

  it("retries a refused send under the same command id, at the revision the Node holds now", async () => {
    const node = makeNode({ revision: "4" });
    node.refuse("turn.send", { nextRevision: "9" });
    const failure = await failureOf(
      node,
      deliver(SESSION, { mode: "queue", text: "Fix it" }),
    );
    expect(failure.text).toBe("The Node is busy.");
    const result = await runOn(node, failure.again);
    expect(result._tag).toBe("Success");
    const [first, second] = node.sent("turn.send");
    expect(second?.commandId).toBe(first?.commandId);
    expect(second?.expectedRevision).toBe("9");
    expect(node.methods()).toContain("session.show");
  });

  // A restarted Node recovers the Session and moves its revision past the page's read.
  it("sends once more, under the same command id, when the Node refused it at a revision that moved", async () => {
    const node = makeNode({ revision: "4" });
    node.refuse("turn.send", { error: MOVED, nextRevision: "9" });
    const result = await runOn(
      node,
      deliver(SESSION, { mode: "queue", text: "Fix it" }),
    );
    expect(result).toMatchObject({ _tag: "Success", success: "started" });
    const [first, second] = node.sent("turn.send");
    expect(first?.expectedRevision).toBe("4");
    expect(second).toMatchObject({
      commandId: first?.commandId,
      expectedRevision: "9",
    });
  });

  it("shows the conflict when the revision did not move, or the send is refused again, and keeps Retry", async () => {
    const still = makeNode();
    still.refuse("turn.send", { error: MOVED });
    const unmoved = await failureOf(
      still,
      deliver({ ...SESSION, revision: "9" }, { mode: "queue", text: "Fix" }),
    );
    expect(unmoved.text).toBe(MOVED.message);
    expect(still.sent("turn.send")).toHaveLength(1);
    const twice = makeNode({ revision: "4" });
    twice.refuse("turn.send", { error: MOVED, nextRevision: "9", times: 2 });
    const again = await failureOf(
      twice,
      deliver(SESSION, { mode: "queue", text: "Fix it" }),
    );
    expect(again.text).toBe(MOVED.message);
    expect(twice.sent("turn.send")).toHaveLength(2);
    const retried = await runOn(twice, again.again);
    expect(retried._tag).toBe("Success");
  });

  it("says a message to a running turn queued behind it", async () => {
    const node = makeNode({ running: true });
    expect(
      await runOn(node, deliver(SESSION, { mode: "queue", text: "Later" })),
    ).toMatchObject({
      success: "queued",
    });
    expect(node.methods()).toEqual(["session.show", "turn.send"]);
    expect(node.sent("turn.send")).toMatchObject([{ expectedRevision: "9" }]);
  });

  it("reads the current Session revision and steers the running turn without a prompt", async () => {
    const node = makeNode({ running: true });
    const result = await runOn(
      node,
      deliver(SESSION, { mode: "steer", text: "Use pnpm" }),
    );
    expect(result).toMatchObject({ success: "steered" });
    expect(node.methods()).toEqual([
      "session.show",
      "turn.queue.list",
      "turn.steer.preview",
      "turn.steer.confirm",
    ]);
    const [preview] = node.sent("turn.steer.preview");
    const [confirm] = node.sent("turn.steer.confirm");
    expect(preview).toMatchObject({
      expectedRevision: "9",
      turnId: "turn_live",
    });
    expect(confirm?.commandId).toBe(preview?.commandId);
  });

  // The turn ends between the read of the active turn and the steer: Retry reads it again instead of steering the ended one.
  it.each(["turn.steer.preview", "turn.steer.confirm"])(
    "shows the Node's words when %s finds the turn ended, and on Retry reads the active turn again and sends the message under the same command id",
    async (method) => {
      const node = makeNode({ running: true });
      node.refuse(method, { error: TURN_ENDED });
      const failure = await failureOf(
        node,
        deliver(SESSION, { mode: "steer", text: "Use pnpm" }),
      );
      expect(failure.text).toBe(TURN_ENDED.message);
      node.endTurn();
      const result = await runOn(node, failure.again);
      expect(result).toMatchObject({ _tag: "Success", success: "started" });
      expect(node.methods().slice(-3)).toEqual([
        "session.show",
        "turn.queue.list",
        "turn.send",
      ]);
      const [preview] = node.sent("turn.steer.preview");
      const [send] = node.sent("turn.send");
      expect(send?.commandId).toBe(preview?.commandId);
      expect(send?.expectedRevision).toBe("9");
    },
  );

  it("sends a steer as a new turn when nothing runs", async () => {
    const node = makeNode();
    expect(
      await runOn(node, deliver(SESSION, { mode: "steer", text: "Go" })),
    ).toMatchObject({
      success: "started",
    });
    expect(node.methods()).toEqual([
      "session.show",
      "turn.queue.list",
      "turn.send",
    ]);
  });

  it("says a steer with files started a turn when nothing runs, and sends it now when one does", async () => {
    const attachments = [
      { data: "iVBORw0KGgo=", mediaType: "image/png", name: "a.png" },
    ];
    const idle = makeNode();
    expect(
      await runOn(
        idle,
        deliver(SESSION, { attachments, mode: "steer", text: "Look" }),
      ),
    ).toMatchObject({ success: "started" });
    expect(idle.sent("turn.send")[0]?.delivery).toBeUndefined();
    const busy = makeNode({ running: true });
    await runOn(
      busy,
      deliver(SESSION, { attachments, mode: "steer", text: "Look" }),
    );
    expect(busy.methods()).toEqual([
      "session.show",
      "turn.queue.list",
      "turn.send",
    ]);
    expect(busy.sent("turn.send")[0]).toMatchObject({ delivery: "now" });
  });
});

describe("changeQueued", () => {
  it("removes, sends now and edits a queued message at its own revision", async () => {
    const node = makeNode();
    const queued = { revision: "1", turnId: "turn_two" };
    const promoted = await runOn(
      node,
      changeQueued(queued, { kind: "promote" }),
    );
    const edited = await runOn(
      node,
      changeQueued(queued, { kind: "edit", text: "Then test it." }),
    );
    expect([promoted._tag, edited._tag]).toEqual(["Success", "Success"]);
    expect(node.sent("turn.queue.promote")[0]).toMatchObject({
      expectedRevision: "1",
      turnId: "turn_two",
    });
    expect(node.sent("turn.queue.edit")[0]).toMatchObject({
      expectedRevision: "1",
      input: { text: "Then test it.", type: "text" },
      turnId: "turn_two",
    });
  });

  it("says so when the message already left the queue, for each change", async () => {
    const node = makeNode();
    const gone = { revision: "1", turnId: "turn_gone" };
    const failures = await Promise.all(
      (
        [
          { kind: "cancel" },
          { kind: "promote" },
          { kind: "edit", text: "Too late." },
        ] as const
      ).map((change) => runOn(node, changeQueued(gone, change))),
    );
    expect(failures).toMatchObject([
      {
        _tag: "Failure",
        failure: {
          text: "That message already started, so it was not removed.",
        },
      },
      { _tag: "Failure", failure: { text: "That message already started." } },
      {
        _tag: "Failure",
        failure: { text: "That message left the queue, so nothing changed." },
      },
    ]);
  });

  it("says the message left the queue when the Node no longer holds it queued", async () => {
    const node = makeNode();
    expect(
      await runOn(
        node,
        changeQueued(
          { revision: "1", turnId: "turn_cancelled" },
          { kind: "promote" },
        ),
      ),
    ).toMatchObject({
      _tag: "Failure",
      failure: { text: "That message left the queue, so nothing changed." },
    });
  });
});

describe("queuedText", () => {
  it("reads a queued message's whole text, not the queue's start of it, with the revision it holds", async () => {
    const node = makeNode();
    expect(await runOn(node, queuedText("turn_two"))).toMatchObject({
      _tag: "Success",
      success: { revision: expect.any(String), text: "A long message, whole." },
    });
    expect(node.sent("turn.show")[0]).toMatchObject({ turnId: "turn_two" });
  });
});

describe("a start that stops half-way", () => {
  it("resumes the same Session on Retry instead of creating a second one", async () => {
    const node = makeNode();
    node.refuse("turn.send");
    const failure = await failureOf(
      node,
      messageTo({ kind: "new", projectId: "project_one" }, "Fix the build", {
        mode: "queue",
        starts: [{ executor: "harness-a" }],
      }),
    );
    expect(node.created.size).toBe(1);
    const result = await runOn(node, failure.again);
    expect(result).toMatchObject({
      _tag: "Success",
      success: { sessionId: "session_1" },
    });
    expect(node.created.size).toBe(1);
    const sends = node.sent("turn.send");
    expect(sends).toHaveLength(2);
    expect(sends[1]?.commandId).toBe(sends[0]?.commandId);
  });

  it("sends a message to a started Session's manager as a turn", async () => {
    const node = makeNode();
    const manager = entryOf({ id: "session_one" });
    const result = await runOn(
      node,
      messageTo(
        { kind: "manager", manager, projectId: "project_one" },
        "Plan the week",
        { mode: "queue", starts: [] },
      ),
    );
    expect(result).toMatchObject({ success: "started" });
  });
});

describe("a refusal the view hears", () => {
  it("reaches the view with the Node's words and leaves the frame's notice empty, so it never shows twice", async () => {
    const told: string[] = [];
    const left = await Effect.runPromise(
      tellingFailure(
        Effect.fail({ text: "The Node is busy.", unanswered: true } as const),
        ({ text }) => {
          told.push(text);
        },
      ).pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(
            Connection,
            makeConnection(
              fakePage(() => Response.json({}, { status: 500 })).platform,
            ),
          ),
        ),
      ),
    );
    expect(told).toEqual(["The Node is busy."]);
    expect(left).toEqual({ text: "" });
  });
});
