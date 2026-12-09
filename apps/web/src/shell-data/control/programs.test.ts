import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection, readNode } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";

import {
  NO_GOAL,
  previewPause,
  readControl,
  resumeControl,
  retryControl,
} from "./programs";

const AT = "2026-12-03T08:00:00.000Z";
/** JSON's null: the Node's word for a Session with no goal. */
const NULL: unknown = JSON.parse("null");
const SESSION = "session_one";
const GOAL_REVISION = "3";
const SESSION_REVISION = "9";

const payloadOf = (sent: Sent): object =>
  Reflect.get(JSON.parse(sent.body), "payload") as object;
const methodOf = (sent: Sent): string =>
  String(Reflect.get(payloadOf(sent), "method"));
const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(payloadOf(sent), "parameters") as Record<string, unknown>;

const goalIn = (state: string, revision = GOAL_REVISION) => ({
  budget: NULL,
  digest: `sha256:${"a".repeat(64)}`,
  dod: [],
  revision,
  sessionId: SESSION,
  setAt: AT,
  state,
  text: "Keep the tree tidy",
  version: 1,
});

const REFUSAL = "The Node refused this on purpose.";

/** The Node's `goal.show` answer for a Session with `goal`, none when absent. */
const goalShown = (sent: Sent, goal?: string, revision = GOAL_REVISION) =>
  succeeded(sent, {
    goal: goal === undefined ? NULL : goalIn(goal, revision),
    method: "goal.show",
    revision: goal === undefined ? NULL : revision,
    sessionId: SESSION,
  });

/**
 * A Node whose Session has `goal` (none when absent) and `state`. It answers
 * the reads, refuses writes with `REFUSAL`, and accepts a resume when
 * given a revision for its reply.
 */
const nodeWith = (
  goal?: string,
  state = "idle",
  {
    resumeRevision,
    ...fields
  }: {
    readonly recovery?: { readonly code: string; readonly message: string };
    readonly resumeRevision?: string;
  } = {},
) =>
  fakePage((sent) => {
    const method = methodOf(sent);
    switch (method) {
      case "session.resume": {
        const revision = resumeRevision;
        if (revision === undefined)
          return failedWith(sent, {
            code: "storage_conflict",
            message: REFUSAL,
          });
        return succeeded(sent, {
          delivery: "new",
          method,
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: revision,
            commandId: parametersOf(sent).commandId,
            createdAt: AT,
            eventCursor: "40",
            method,
            receiptId: "receipt_resume",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: SESSION, type: "session" },
            updatedAt: AT,
          },
          session: sessionRecord(SESSION, { revision, state: "recovering" }),
        });
      }
      case "goal.show":
        return goalShown(sent, goal);
      case "session.show":
        return succeeded(sent, {
          method,
          session: sessionRecord(SESSION, {
            revision: SESSION_REVISION,
            state,
            ...fields,
          }),
        });
      default:
        return failedWith(sent, { code: "storage_conflict", message: REFUSAL });
    }
  });

type Page = ReturnType<typeof fakePage>;

const run = <TValue, TError>(
  page: Page,
  program: Effect.Effect<TValue, TError, Connection>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.match({
        onFailure: (failure) => ({ failure }),
        onSuccess: (value) => ({ value }),
      }),
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

/**
 * A Node whose goal and Session a test moves on between two programs run
 * over one connection, so the second runs well inside the read gate's
 * answer life of the first. It answers the reads and refuses every write.
 */
const movingNode = () => {
  const node = {
    goal: "active",
    goalRevision: GOAL_REVISION,
    sessionRevision: SESSION_REVISION,
    state: "idle",
  };
  const page = fakePage((sent) => {
    const method = methodOf(sent);
    if (method === "goal.show")
      return goalShown(sent, node.goal, node.goalRevision);
    if (method === "session.show")
      return succeeded(sent, {
        method,
        session: sessionRecord(SESSION, {
          revision: node.sessionRevision,
          state: node.state,
        }),
      });
    return failedWith(sent, { code: "storage_conflict", message: REFUSAL });
  });
  const connection = Layer.succeed(Connection, makeConnection(page.platform));
  const runOn = <TValue, TError>(
    program: Effect.Effect<TValue, TError, Connection>,
  ) =>
    Effect.runPromise(program.pipe(Effect.result, Effect.provide(connection)));
  return { node, page, runOn };
};

/** A plain read of the Session, as the page's lists make: the gate holds its answer. */
const showSession = readNode((client, options) =>
  client.showSession({ sessionId: SESSION }, options),
);

const writesOf = (page: Page) =>
  page.sent
    .filter((sent) => !["goal.show", "session.show"].includes(methodOf(sent)))
    .map((sent) => ({ method: methodOf(sent), ...parametersOf(sent) }));

describe("readControl", () => {
  it("names an open goal's state and whether the Session stopped", async () => {
    expect(
      await run(nodeWith("paused"), readControl(SESSION, false)),
    ).toMatchObject({ value: { goal: "paused", stopped: false } });
    expect(await run(nodeWith(), readControl(SESSION, true))).toMatchObject({
      value: { stopped: true },
    });
  });

  it("reads a goal set since the last read, past the answer the page shares for a moment", async () => {
    const node: { goal?: string } = {};
    const page = fakePage((sent) => goalShown(sent, node.goal));
    const connection = Layer.succeed(Connection, makeConnection(page.platform));
    const read = () =>
      Effect.runPromise(
        readControl(SESSION, false).pipe(Effect.provide(connection)),
      );
    expect(await read()).toEqual({ stopped: false });
    node.goal = "active";
    // Well inside the read gate's answer life: a held answer would still say none.
    expect(await read()).toEqual({ goal: "active", stopped: false });
  });

  it("offers no Pause for an ended goal or one the Node does not show", async () => {
    expect(
      await run(nodeWith("done"), readControl(SESSION, false)),
    ).toMatchObject({ value: { stopped: false } });
    const refusing = fakePage((sent) =>
      failedWith(sent, { code: "storage_unavailable", message: "No." }),
    );
    expect(await run(refusing, readControl(SESSION, false))).toMatchObject({
      value: { stopped: false },
    });
  });
});

describe("previewPause", () => {
  it("asks for the preview at the goal's revision and passes the Node's words on", async () => {
    const page = nodeWith("active");
    expect(await run(page, previewPause(SESSION))).toMatchObject({
      failure: { text: REFUSAL },
    });
    expect(writesOf(page)).toEqual([
      expect.objectContaining({
        expectedRevision: GOAL_REVISION,
        method: "session.pause.preview",
        sessionId: SESSION,
      }),
    ]);
  });

  it("asks at the goal's revision now, past a goal answer the page read just before it moved", async () => {
    const { node, page, runOn } = movingNode();
    await runOn(readControl(SESSION, false));
    // A goal edit or a turn moves the goal on inside the read gate's answer life.
    node.goalRevision = "4";
    await runOn(previewPause(SESSION));
    expect(writesOf(page)).toEqual([
      expect.objectContaining({
        expectedRevision: "4",
        method: "session.pause.preview",
      }),
    ]);
  });

  it("refuses in plain words, and sends nothing, for a Session with no open goal or one a pause holds", async () => {
    const pages = [nodeWith(), nodeWith("paused")];
    const results = await Promise.all(
      pages.map((page) => run(page, previewPause(SESSION))),
    );
    expect(results).toEqual([{ failure: NO_GOAL }, { failure: NO_GOAL }]);
    expect(pages.flatMap(writesOf)).toEqual([]);
  });
});

describe("resumeControl", () => {
  it("lifts a pause first: the goal moves to active at its revision", async () => {
    const page = nodeWith("paused", "stopped");
    expect(await run(page, resumeControl(SESSION))).toMatchObject({
      failure: { text: REFUSAL },
    });
    // The refused lift stops the resume there: nothing starts the Session.
    expect(writesOf(page)).toEqual([
      expect.objectContaining({
        expectedRevision: GOAL_REVISION,
        method: "goal.transition",
        state: "active",
      }),
    ]);
  });

  it("starts a stopped Session again at its revision", async () => {
    const page = nodeWith(undefined, "stopped");
    expect(await run(page, resumeControl(SESSION))).toMatchObject({
      failure: { text: REFUSAL },
    });
    expect(writesOf(page)).toEqual([
      expect.objectContaining({
        expectedRevision: SESSION_REVISION,
        method: "session.resume",
        sessionId: SESSION,
      }),
    ]);
  });

  it("keeps the revision returned while the Node recovers the Session", async () => {
    const page = nodeWith(undefined, "stopped", { resumeRevision: "10" });
    expect(await run(page, resumeControl(SESSION))).toEqual({ value: "10" });
  });

  it("starts a failed Session again at its revision, as a Retry asks, and leaves its paused goal paused", async () => {
    const page = nodeWith("paused", "failed");
    await run(page, retryControl(SESSION));
    expect(writesOf(page)).toEqual([
      expect.objectContaining({
        expectedRevision: SESSION_REVISION,
        method: "session.resume",
        sessionId: SESSION,
      }),
    ]);
  });

  it("lifts a pause and starts the Session again as the Node holds them now, past answers the page read just before", async () => {
    const { node, page, runOn } = movingNode();
    await runOn(Effect.all([readControl(SESSION, false), showSession]));
    // Another client pauses the goal and stops the Session inside the answer life.
    node.goal = "paused";
    node.goalRevision = "4";
    node.state = "stopped";
    node.sessionRevision = "10";
    await runOn(resumeControl(SESSION));
    // The refused lift stops the resume there.
    expect(writesOf(page)).toEqual([
      expect.objectContaining({
        expectedRevision: "4",
        method: "goal.transition",
        state: "active",
      }),
    ]);
  });

  it("leaves a Session neither paused nor stopped as it is", async () => {
    const page = nodeWith("active");
    expect(await run(page, resumeControl(SESSION))).toMatchObject({
      value: SESSION_REVISION,
    });
    expect(writesOf(page)).toEqual([]);
  });
});

describe("retryControl", () => {
  it("starts the Session again at its revision now, past a Session answer the page read just before it failed", async () => {
    const { node, page, runOn } = movingNode();
    await runOn(showSession);
    node.state = "failed";
    node.sessionRevision = "10";
    await runOn(retryControl(SESSION));
    expect(writesOf(page)).toEqual([
      expect.objectContaining({
        expectedRevision: "10",
        method: "session.resume",
      }),
    ]);
  });

  it("starts a recovering Session again once the Node stopped retrying it, and leaves one that still retries alone", async () => {
    const stopped = nodeWith(undefined, "recovering", {
      recovery: { code: "recovery_exhausted", message: "Retries ran out." },
    });
    const retrying = nodeWith(undefined, "recovering");
    await run(stopped, retryControl(SESSION));
    await run(retrying, retryControl(SESSION));
    expect(writesOf(stopped)).toEqual([
      expect.objectContaining({
        expectedRevision: SESSION_REVISION,
        method: "session.resume",
      }),
    ]);
    expect(writesOf(retrying)).toEqual([]);
  });
});
