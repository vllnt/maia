import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  createConnection,
  createExecutorSession,
  FAIL_MARKER,
  HANG_MARKER,
  launchSession,
  ledger,
  pollUntil,
  registerWorkspace,
  sessionRequest,
  sessionRevision,
  startExecutorSession,
  type Swarm,
  turnRequest,
  unique,
  waitAnyTurn,
  withSwarm,
} from "../testing/swarm.js";

const observe = (swarm: Swarm, sessionIds: readonly string[]) =>
  Effect.flatMap(
    sessionRequest(swarm, {
      method: "session.observe",
      parameters: { sessionIds: [...sessionIds] },
    }),
    (result) =>
      result.method === "session.observe"
        ? Effect.succeed(
            Object.fromEntries(
              result.items.map((item) => [item.sessionId, item.attention]),
            ),
          )
        : Effect.die("session.observe"),
  );

/** The whole Node's Session list: each listed Session's attention, by ID. */
const list = (
  swarm: Swarm,
  filter: {
    readonly attention?: boolean;
    readonly limit?: number;
    readonly states?: readonly ("failed" | "running")[];
  } = {},
) =>
  Effect.flatMap(
    sessionRequest(swarm, {
      method: "session.list",
      parameters: {
        afterCursor: "0",
        limit: filter.limit ?? 50,
        ...(filter.attention === undefined
          ? {}
          : { attention: filter.attention }),
        ...(filter.states === undefined ? {} : { states: [...filter.states] }),
      },
    }),
    (result) =>
      result.method === "session.list"
        ? Effect.succeed({
            attention: Object.fromEntries(
              (result.attention ?? []).map((item) => [
                item.sessionId,
                item.attention,
              ]),
            ),
            ids: result.items.map((session) => session.id),
            more: result.nextCursor !== undefined,
          })
        : Effect.die("session.list"),
  );

const askQuestion = (
  swarm: Swarm,
  input: { readonly projectId: string; readonly sessionId: string },
) =>
  Effect.gen(function* () {
    const created = yield* swarm.database.executeInteractionRequest(
      "actor_local_user",
      {
        method: "interaction.create",
        parameters: {
          body: "Which branch should the fix target?",
          commandId: unique("command_interaction"),
          expectedSessionRevision: yield* sessionRevision(
            swarm,
            input.sessionId,
          ),
          kind: "question",
          origin: { kind: "external-cli" },
          projectId: input.projectId,
          sessionId: input.sessionId,
          subject: "Branch",
        },
      },
    );
    if (created.method !== "interaction.create")
      return yield* Effect.die("interaction.create");
    return created.interaction.interactionId;
  });

describe("session.observe attention from durable Session state", () => {
  it("names a failed launch, an open question and a settled dispatch nobody reviewed", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const [quiet, worker] = yield* Effect.all([
          startExecutorSession(swarm, { connectionId, workspaceId }),
          startExecutorSession(swarm, { connectionId, workspaceId }),
        ]);
        const asked = yield* createExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        yield* askQuestion(swarm, { projectId, sessionId: asked });
        yield* launchSession(swarm, asked);
        const broken = yield* createExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        swarm.failingSessions.add(broken);
        yield* launchSession(swarm, broken, "failed");
        const created = yield* ledger(swarm, {
          method: "run.ledger.create",
          parameters: {
            commandId: unique("command_create"),
            tasks: [{ clientKey: "only", dependsOn: [], objective: "Review." }],
            workspaceId,
          },
        });
        if (created.method !== "run.ledger.create")
          return yield* Effect.die("run.ledger.create");
        const task = created.tasks[0];
        if (task === undefined) return yield* Effect.die("task");
        const sent = yield* ledger(swarm, {
          method: "run.ledger.task.dispatch",
          parameters: {
            commandId: unique("command_dispatch"),
            expectedSessionRevision: yield* sessionRevision(swarm, worker),
            expectedTaskRevision: task.revision,
            runId: created.run.id,
            sessionId: worker,
            taskId: task.id,
          },
        });
        if (sent.method !== "run.ledger.task.dispatch")
          return yield* Effect.die("run.ledger.task.dispatch");
        yield* waitAnyTurn(swarm, [sent.turn.id]);
        const ids = [quiet, asked, worker, broken];
        const before = yield* observe(swarm, ids);
        const listed = {
          all: yield* list(swarm),
          failed: yield* list(swarm, { states: ["failed"] }),
          firstNeedingAttention: yield* list(swarm, {
            attention: true,
            limit: 1,
          }),
          needingAttention: yield* list(swarm, { attention: true }),
          runningNeedingAttention: yield* list(swarm, {
            attention: true,
            states: ["running"],
          }),
        };
        yield* ledger(swarm, {
          method: "run.ledger.task.settle",
          parameters: {
            commandId: unique("command_settle"),
            evidence: "Reviewed.",
            expectedTaskRevision: sent.task.revision,
            outcome: "succeeded",
            runId: created.run.id,
            sessionId: worker,
            taskId: task.id,
          },
        });
        return {
          after: yield* observe(swarm, ids),
          before,
          ids: { asked, broken, quiet, worker },
          listed,
          listedAfter: yield* list(swarm, { attention: true }),
        };
      }),
    );
    const { asked, broken, quiet, worker } = outcome.ids;
    expect(outcome.before).toEqual({
      [asked]: "question",
      [broken]: "failed",
      [quiet]: undefined,
      [worker]: "settled_unreviewed",
    });
    expect(outcome.after).toEqual({
      [asked]: "question",
      [broken]: "failed",
      [quiet]: undefined,
      [worker]: undefined,
    });
    const { listed, listedAfter } = outcome;
    expect(listed.all.ids).toEqual([quiet, worker, asked, broken]);
    expect(listed.all.attention).toEqual({
      [asked]: "question",
      [broken]: "failed",
      [worker]: "settled_unreviewed",
    });
    expect(listed.needingAttention.ids).toEqual([worker, asked, broken]);
    expect(listed.needingAttention.attention).toEqual(listed.all.attention);
    expect(listed.firstNeedingAttention).toEqual({
      attention: { [worker]: "settled_unreviewed" },
      ids: [worker],
      more: true,
    });
    expect(listed.failed.ids).toEqual([broken]);
    expect(listed.runningNeedingAttention.ids).toEqual([worker, asked]);
    expect(listedAfter.ids).toEqual([asked, broken]);
  });
});

describe("session.observe attention clears when nothing needs a person", () => {
  it("ignores answered and cancelled questions and a settled dispatch with a later turn pending", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const worker = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const [answered, cancelled] = yield* Effect.all([
          createExecutorSession(swarm, { connectionId, workspaceId }),
          createExecutorSession(swarm, { connectionId, workspaceId }),
        ]);
        const answeredId = yield* askQuestion(swarm, {
          projectId,
          sessionId: answered,
        });
        const cancelledId = yield* askQuestion(swarm, {
          projectId,
          sessionId: cancelled,
        });
        yield* launchSession(swarm, answered);
        yield* launchSession(swarm, cancelled);
        const asked = yield* observe(swarm, [answered, cancelled]);
        yield* swarm.database.executeInteractionRequest("actor_local_user", {
          method: "interaction.respond",
          parameters: {
            answer: { kind: "text", value: "Target main." },
            commandId: unique("command_answer"),
            expectedRevision: "1",
            interactionId: answeredId,
          },
        });
        yield* swarm.database.executeInteractionRequest("actor_local_user", {
          method: "interaction.cancel",
          parameters: {
            commandId: unique("command_cancel"),
            expectedRevision: "1",
            interactionId: cancelledId,
          },
        });
        const created = yield* ledger(swarm, {
          method: "run.ledger.create",
          parameters: {
            commandId: unique("command_create"),
            tasks: [{ clientKey: "only", dependsOn: [], objective: "Build." }],
            workspaceId,
          },
        });
        if (created.method !== "run.ledger.create")
          return yield* Effect.die("run.ledger.create");
        const task = created.tasks[0];
        if (task === undefined) return yield* Effect.die("task");
        const sent = yield* ledger(swarm, {
          method: "run.ledger.task.dispatch",
          parameters: {
            commandId: unique("command_dispatch"),
            expectedSessionRevision: yield* sessionRevision(swarm, worker),
            expectedTaskRevision: task.revision,
            runId: created.run.id,
            sessionId: worker,
            taskId: task.id,
          },
        });
        if (sent.method !== "run.ledger.task.dispatch")
          return yield* Effect.die("run.ledger.task.dispatch");
        yield* waitAnyTurn(swarm, [sent.turn.id]);
        const settled = yield* observe(swarm, [worker]);
        yield* turnRequest(swarm, {
          method: "turn.send",
          parameters: {
            commandId: unique("command_turn"),
            expectedRevision: yield* sessionRevision(swarm, worker),
            input: { text: `Keep going ${HANG_MARKER}`, type: "text" },
            sessionId: worker,
          },
        });
        return {
          asked,
          ids: { answered, cancelled, worker },
          resolved: yield* observe(swarm, [answered, cancelled, worker]),
          settled,
        };
      }),
    );
    const { answered, cancelled, worker } = outcome.ids;
    expect(outcome.asked).toEqual({
      [answered]: "question",
      [cancelled]: "question",
    });
    expect(outcome.settled).toEqual({ [worker]: "settled_unreviewed" });
    expect(outcome.resolved).toEqual({
      [answered]: undefined,
      [cancelled]: undefined,
      [worker]: undefined,
    });
  });
});

const sendTurn = (swarm: Swarm, sessionId: string, text: string) =>
  Effect.gen(function* () {
    const sent = yield* turnRequest(swarm, {
      method: "turn.send",
      parameters: {
        commandId: unique("command_turn"),
        expectedRevision: yield* sessionRevision(swarm, sessionId),
        input: { text, type: "text" },
        sessionId,
      },
    });
    if (sent.method !== "turn.send") return yield* Effect.die("turn.send");
    const settled = yield* waitAnyTurn(swarm, [sent.turn.id]);
    return settled.turns[0]?.state;
  });

describe("session attention for a running Session whose last turn failed", () => {
  it("flags the failed turn until a later turn completes", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const [worker, quiet] = yield* Effect.all([
          startExecutorSession(swarm, { connectionId, workspaceId }),
          startExecutorSession(swarm, { connectionId, workspaceId }),
        ]);
        yield* sendTurn(swarm, quiet, "Read the README.");
        const failedTurn = yield* sendTurn(
          swarm,
          worker,
          `Build ${FAIL_MARKER}`,
        );
        const state = (yield* swarm.database.showSession(worker)).session.state;
        const failed = {
          listed: yield* list(swarm, { attention: true }),
          observed: yield* observe(swarm, [worker, quiet]),
        };
        const nextTurn = yield* sendTurn(swarm, worker, "Build again.");
        return {
          after: {
            listed: yield* list(swarm, { attention: true }),
            observed: yield* observe(swarm, [worker, quiet]),
          },
          failed,
          ids: { quiet, worker },
          states: [state, failedTurn, nextTurn],
        };
      }),
    );
    const { quiet, worker } = outcome.ids;
    expect(outcome.states).toEqual(["running", "outcome-unknown", "completed"]);
    expect(outcome.failed.observed).toEqual({
      [quiet]: undefined,
      [worker]: "turn_failed",
    });
    expect(outcome.failed.listed).toEqual({
      attention: { [worker]: "turn_failed" },
      ids: [worker],
      more: false,
    });
    expect(outcome.after.observed).toEqual({
      [quiet]: undefined,
      [worker]: undefined,
    });
    expect(outcome.after.listed.ids).toEqual([]);
  });
});

const turnState = (swarm: Swarm, turnId: string) =>
  Effect.map(swarm.database.showTurn(turnId), ({ turn }) => turn.state);

const sendHanging = (swarm: Swarm, sessionId: string) =>
  Effect.gen(function* () {
    const sent = yield* turnRequest(swarm, {
      method: "turn.send",
      parameters: {
        commandId: unique("command_turn"),
        expectedRevision: yield* sessionRevision(swarm, sessionId),
        input: { text: `Wait ${HANG_MARKER}`, type: "text" },
        sessionId,
      },
    });
    if (sent.method !== "turn.send") return yield* Effect.die("turn.send");
    yield* pollUntil(
      turnState(swarm, sent.turn.id),
      (state) => state === "running",
    );
    return sent.turn.id;
  });

const lifecycle = (
  swarm: Swarm,
  method: "session.resume" | "session.stop",
  sessionId: string,
) =>
  Effect.gen(function* () {
    yield* sessionRequest(swarm, {
      method,
      parameters: {
        commandId: unique(`command_${method}`),
        expectedRevision: yield* sessionRevision(swarm, sessionId),
        sessionId,
      },
    });
    yield* pollUntil(
      swarm.database.showSession(sessionId),
      ({ session }) =>
        session.state === (method === "session.stop" ? "stopped" : "running"),
    );
  });

describe("turn_failed attention ignores turns a person ended", () => {
  it("raises nothing for a turn a stop cut off, after the Session resumes", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const worker = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const cut = yield* sendHanging(swarm, worker);
        yield* lifecycle(swarm, "session.stop", worker);
        const stopped = yield* observe(swarm, [worker]);
        yield* lifecycle(swarm, "session.resume", worker);
        const resumed = {
          listed: yield* list(swarm, { attention: true }),
          observed: yield* observe(swarm, [worker]),
        };
        const failed = yield* sendTurn(swarm, worker, `Build ${FAIL_MARKER}`);
        return {
          afterFailure: yield* observe(swarm, [worker]),
          cut: yield* turnState(swarm, cut),
          failed,
          resumed,
          stopped,
          worker,
        };
      }),
    );
    const { afterFailure, cut, failed, resumed, stopped, worker } = outcome;
    expect(cut).toBe("outcome-unknown");
    expect(stopped).toEqual({ [worker]: undefined });
    expect(resumed.observed).toEqual({ [worker]: undefined });
    expect(resumed.listed.ids).toEqual([]);
    expect(failed).toBe("outcome-unknown");
    expect(afterFailure).toEqual({ [worker]: "turn_failed" });
  });

  it("raises nothing for a Session that stopped after its last turn failed", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const stopped = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        yield* sendTurn(swarm, stopped, `Build ${FAIL_MARKER}`);
        const beforeStop = yield* observe(swarm, [stopped]);
        yield* lifecycle(swarm, "session.stop", stopped);
        const afterStop = yield* observe(swarm, [stopped]);
        yield* lifecycle(swarm, "session.resume", stopped);
        return {
          afterStop,
          beforeStop,
          resumed: yield* observe(swarm, [stopped]),
          stopped,
        };
      }),
    );
    const { afterStop, beforeStop, resumed, stopped } = outcome;
    expect(beforeStop).toEqual({ [stopped]: "turn_failed" });
    expect(afterStop).toEqual({ [stopped]: undefined });
    expect(resumed).toEqual({ [stopped]: undefined });
  });
});
