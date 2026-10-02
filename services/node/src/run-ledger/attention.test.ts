import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  createConnection,
  createExecutorSession,
  launchSession,
  ledger,
  registerWorkspace,
  sessionRequest,
  sessionRevision,
  startExecutorSession,
  type Swarm,
  unique,
  waitAnyTurn,
  withSwarm,
} from "./testing/swarm.js";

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

const askQuestion = (
  swarm: Swarm,
  input: { readonly projectId: string; readonly sessionId: string },
) =>
  Effect.gen(function* () {
    yield* swarm.database.executeInteractionRequest("actor_local_user", {
      method: "interaction.create",
      parameters: {
        body: "Which branch should the fix target?",
        commandId: unique("command_interaction"),
        expectedSessionRevision: yield* sessionRevision(swarm, input.sessionId),
        kind: "question",
        origin: { kind: "external-cli" },
        projectId: input.projectId,
        sessionId: input.sessionId,
        subject: "Branch",
      },
    });
  });

describe("session.observe attention from durable Session state", () => {
  it("names a failed launch, an open question and a settled dispatch nobody reviewed", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(swarm, "claude-code");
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
  });
});
