import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/executor-registry.js";

import { executeSessionRequest } from "./requests.js";
import {
  actorId,
  confirmation,
  openSwitchDatabase,
  projectId,
  startedAt,
  type Target,
} from "./testing/switch-database.js";

const noTurns = "test-bare";

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A switch never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const registry = makeExecutorRegistry([
  testRegistration(EXECUTOR_IDS.codex, runtime),
  testRegistration(EXECUTOR_IDS.claudeCode, runtime),
  testRegistration(noTurns, runtime, {}),
]);
const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});

/** One Node with two accounts of the first executor and one of the second, and a Session on the first account. */
const fixture = Effect.gen(function* () {
  yield* TestClock.setTime(startedAt);
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-switch-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );
  const database = yield* openSwitchDatabase(root);
  const account = Effect.fn("account")(function* (
    name: string,
    executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
  ) {
    const created = yield* database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: `command_${name}`,
        configRootKind: "maia-managed",
        executor,
        maxConcurrentSessions: 4,
        name,
      },
    });
    if (!("connection" in created))
      return yield* Effect.die("A connection was expected.");
    const { connectionId } = created.connection;
    yield* grantConnectionToProject(database, {
      actorId,
      connectionId,
      projectId,
    });
    return connectionId;
  });
  const first = yield* account("team-a", EXECUTOR_IDS.codex);
  const second = yield* account("team-b", EXECUTOR_IDS.codex);
  const other = yield* account("team-c", EXECUTOR_IDS.claudeCode);
  const services = {
    adoptionGuard: () => Effect.void,
    database,
    executors: yield* registry,
    inspector,
    runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
  };
  const created = yield* executeSessionRequest(services, {
    method: "session.create",
    parameters: {
      commandId: "command_source",
      connectionId: first,
      expectedRevision: "0",
      workspaceId: "workspace_01",
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("A create result was expected.");
  return { first, other, second, services, source: created.session };
});

type Fixture = Effect.Success<typeof fixture>;
const preview = Effect.fn("preview")(function* (
  { services, source }: Fixture,
  target: Target,
  commandId = "command_switch",
) {
  const result = yield* executeSessionRequest(services, {
    method: "session.switch.preview",
    parameters: { commandId, sessionId: source.id, target },
  });
  if (result.method !== "session.switch.preview")
    return yield* Effect.die("A preview was expected.");
  return result;
});

const confirm = (
  { services }: Fixture,
  parameters: ReturnType<typeof confirmation>,
) =>
  executeSessionRequest(services, {
    method: "session.switch.confirm",
    parameters,
  });

const confirmed = Effect.fn("confirmed")(function* (
  context: Fixture,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(context, parameters);
  if (result.method !== "session.switch.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

const sessionCount = ({ services }: Fixture) =>
  services.database
    .listSessions({})
    .pipe(Effect.map((listed) => listed.items.length));

it.effect("previews a switch to the second account and persists nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const minted = yield* preview(context, {
      connectionId: context.second,
    });

    expect(minted).toMatchObject({
      expectedRevision: context.source.revision,
      method: "session.switch.preview",
      path: "context-handoff",
      sessionId: context.source.id,
      validUntil: "2026-11-19T10:00:30.000Z",
    });
    expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "confirms a switch to each of two accounts of one executor under a create receipt",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const toSecond = yield* confirmed(
        context,
        confirmation(yield* preview(context, { connectionId: context.second })),
      );

      expect(toSecond).toMatchObject({
        delivery: "new",
        method: "session.switch.confirm",
        path: "context-handoff",
        receipt: {
          actorId,
          method: "session.create",
          target: { id: toSecond.session.id, type: "session" },
        },
        sourceSessionId: context.source.id,
      });
      expect(toSecond.session.executor).toEqual({
        connectionId: context.second,
        kind: EXECUTOR_IDS.codex,
      });
      expect(toSecond.session.labels).toEqual({
        ["fork-of"]: context.source.id,
        ["fork-path"]: "context-handoff",
      });
      expect(toSecond.handoff).toBeUndefined();

      const back = yield* confirmed(
        context,
        confirmation(
          yield* preview(
            { ...context, source: toSecond.session },
            { connectionId: context.first },
            "command_switch_back",
          ),
        ),
      );
      expect(back.session.executor?.connectionId).toBe(context.first);

      const shown = yield* context.services.database.showSession(
        context.source.id,
      );
      expect(shown.session).toMatchObject({
        executor: context.source.executor,
        revision: context.source.revision,
      });
      expect(yield* sessionCount(context)).toBe(3);
    }),
);

it.effect(
  "carries the source's role and parent wakes to its successor, so a worker's successor stays a worker (D-480)",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const created = Effect.fn("created")(function* (
        commandId: string,
        extra: { readonly role?: "worker"; readonly wakeOnChildSettle?: false },
      ) {
        const result = yield* executeSessionRequest(context.services, {
          method: "session.create",
          parameters: {
            commandId,
            connectionId: context.first,
            expectedRevision: "0",
            workspaceId: "workspace_01",
            ...extra,
          },
        });
        if (result.method !== "session.create")
          return yield* Effect.die("A create result was expected.");
        return result.session;
      });
      const sources = [
        yield* created("command_worker", { role: "worker" }),
        yield* created("command_quiet", { wakeOnChildSettle: false }),
        context.source,
      ];
      const successors = yield* Effect.forEach(sources, (source) =>
        Effect.gen(function* () {
          const switched = yield* confirmed(
            context,
            confirmation(
              yield* preview(
                { ...context, source },
                { connectionId: context.second },
                `command_switch_${source.id}`,
              ),
            ),
          );
          const { role } = yield* context.services.database.readSessionLineage(
            switched.session.id,
          );
          return [role, switched.session.wakeOnChildSettle];
        }),
      );
      expect(successors).toEqual([
        ["worker", undefined],
        ["orchestrator", undefined],
        ["orchestrator", true],
      ]);
    }),
);

it.effect("leaves the new executor's account to the Node", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const switched = yield* confirmed(
      context,
      confirmation(
        yield* preview(context, { executor: EXECUTOR_IDS.claudeCode }),
      ),
    );

    expect(switched.session.executor).toEqual({
      connectionId: context.other,
      kind: EXECUTOR_IDS.claudeCode,
    });
  }),
);

it.effect("replays a confirmed switch after its preview expires", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    const first = yield* confirmed(context, parameters);
    yield* TestClock.adjust("31 seconds");

    const retried = yield* confirmed(context, parameters);

    expect(retried).toMatchObject({
      delivery: "duplicate",
      receipt: { receiptId: first.receipt.receiptId },
    });
    expect(retried.session.id).toBe(first.session.id);
    expect(yield* sessionCount(context)).toBe(2);
  }),
);

it.effect(
  "previews a switch this command already created again on a full Node, so its retry replays",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const target = { connectionId: context.second };
      const first = yield* confirmed(
        context,
        confirmation(yield* preview(context, target)),
      );
      const full = {
        ...context,
        services: {
          ...context.services,
          database: {
            ...context.services.database,
            requireSuccessorStart: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "saturated",
                  "The active session capacity is exhausted.",
                  true,
                ),
              ),
          },
        },
      };

      const retried = yield* confirmed(
        full,
        confirmation(yield* preview(full, target)),
      );
      const other = yield* Effect.flip(preview(full, target, "command_other"));

      expect(retried.session.id).toBe(first.session.id);
      expect(retried.delivery).toBe("duplicate");
      expect(other.code).toBe("saturated");
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

/** The preview of an in-place switch of the model alone, as its confirmation takes it. */
const modelPreview = Effect.fn("modelPreview")(function* ({
  services,
  source,
}: Fixture) {
  const result = yield* executeSessionRequest(services, {
    method: "session.switch.preview",
    parameters: {
      commandId: "command_model",
      mode: "in-place",
      sessionId: source.id,
      target: { model: "model-next" },
    },
  });
  if (result.method !== "session.switch.preview")
    return yield* Effect.die("A preview was expected.");
  return { ...confirmation(result), mode: "in-place" as const };
});

/** The fixture whose runtimes record each Session they stop or activate: a restart does both. */
const recordingRestarts = Effect.fn("recordingRestarts")(function* (
  context: Fixture,
) {
  const restarts: string[] = [];
  const record = (step: string) =>
    Effect.sync(() => {
      restarts.push(step);
    });
  const recording: ExecutorRuntimeService = {
    ...runtime,
    activateSession: () => record("activate"),
    stopSession: () => record("stop").pipe(Effect.as(true)),
  };
  const executors = yield* makeExecutorRegistry([
    testRegistration(EXECUTOR_IDS.codex, recording),
    testRegistration(EXECUTOR_IDS.claudeCode, recording),
    testRegistration(noTurns, recording, {}),
  ]);
  return {
    context: { ...context, services: { ...context.services, executors } },
    restarts,
  };
});

const modelOf = ({ services, source }: Fixture) =>
  services.database
    .showSession(source.id)
    .pipe(Effect.map(({ session }) => session));

describe("a same-account, model-only in-place switch", () => {
  it.effect(
    "changes the next turn's model with no restart, under the switch's receipt",
    () =>
      Effect.gen(function* () {
        const { context, restarts } = yield* recordingRestarts(yield* fixture);
        const before = yield* modelOf(context);

        const switched = yield* confirmed(
          context,
          yield* modelPreview(context),
        );

        expect(switched).toMatchObject({
          delivery: "new",
          mode: "in-place",
          receipt: {
            commandId: "command_model",
            method: "session.switch.confirm",
          },
          session: {
            executor: { connectionId: context.first, model: "model-next" },
            id: context.source.id,
            state: before.state,
          },
          sourceSessionId: context.source.id,
        });
        expect((yield* modelOf(context)).executor?.model).toBe("model-next");
        expect(restarts).toEqual([]);
        expect(yield* sessionCount(context)).toBe(1);
      }),
  );

  it.effect(
    "refuses a preview that expired or whose proof changed, and keeps the model",
    () =>
      Effect.gen(function* () {
        const context = yield* fixture;
        const before = yield* modelOf(context);
        const parameters = yield* modelPreview(context);

        const changed = yield* Effect.flip(
          confirm(context, { ...parameters, proof: "q".repeat(43) }),
        );
        yield* TestClock.adjust("31 seconds");
        const expired = yield* Effect.flip(confirm(context, parameters));

        [changed, expired].forEach((refused) => {
          expect(refused).toMatchObject({
            code: "storage_conflict",
            message:
              "The switch confirmation no longer matches its preview or has expired.",
          });
        });
        expect(yield* modelOf(context)).toEqual(before);
      }),
  );

  it.effect(
    "replays a model switch it made after its preview expires, with the Goal it carried",
    () =>
      Effect.gen(function* () {
        const context = yield* fixture;
        yield* context.services.database.executeGoalRequest(actorId, {
          method: "goal.set",
          parameters: {
            commandId: "command_goal",
            sessionId: context.source.id,
            text: "Ship it.",
          },
        });
        const parameters = yield* modelPreview(context);
        const first = yield* confirmed(context, parameters);
        yield* TestClock.adjust("31 seconds");

        const retried = yield* confirmed(context, parameters);

        expect(first.goalCarried).toBe(true);
        expect(retried).toMatchObject({
          delivery: "duplicate",
          goalCarried: true,
          receipt: { receiptId: first.receipt.receiptId },
        });
        expect((yield* modelOf(context)).revision).toBe(first.session.revision);
      }),
  );
});

it.effect("refuses an expired preview and creates nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    yield* TestClock.adjust("31 seconds");

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The switch confirmation no longer matches its preview or has expired.",
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a confirmation that is not what this Node's preview minted",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = confirmation(
        yield* preview(context, { connectionId: context.second }),
      );
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, target: { connectionId: context.first } },
        { ...minted, validUntil: "2026-11-19T11:00:00.000Z" },
        { ...minted, commandId: "command_other" },
      ];

      const refused = yield* Effect.forEach(forged, (parameters) =>
        Effect.flip(confirm(context, parameters)),
      );

      expect(refused.map(({ code }) => code)).toEqual(
        forged.map(() => "storage_conflict"),
      );
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses a confirmation after the Session moved on", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    yield* executeSessionRequest(context.services, {
      method: "session.rename",
      parameters: {
        commandId: "command_rename",
        expectedRevision: context.source.revision,
        sessionId: context.source.id,
        title: "Renamed",
      },
    });

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message: "The Session changed since the switch preview.",
      retryable: true,
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a switch to an executor without a turn start, naming the executor and the capability",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const target = { executor: noTurns };
      const forged = {
        commandId: "command_switch",
        expectedRevision: context.source.revision,
        inputDigest: "0".repeat(64),
        proof: "A".repeat(43),
        sessionId: context.source.id,
        target,
        validUntil: "2026-11-19T10:00:30.000Z",
      };

      const refusals = [
        yield* Effect.flip(preview(context, target)),
        yield* Effect.flip(confirm(context, forged)),
      ];

      refusals.forEach((refusal) => {
        expect(refusal.code).toBe("command_not_implemented");
        expect(refusal.message).toContain(`The ${noTurns} executor`);
        expect(refusal.message).toContain("cannot fork");
        expect(refusal.message).toContain("turnStart");
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses a switch that leaves the Session where it runs", () =>
  Effect.gen(function* () {
    const context = yield* fixture;

    const refused = yield* Effect.flip(
      preview(context, { connectionId: context.first }),
    );

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The Session already runs on that executor, connection and model.",
    });
  }),
);

it.effect("refuses an account the Node does not have at the preview", () =>
  Effect.gen(function* () {
    const context = yield* fixture;

    const refused = yield* Effect.flip(
      preview(context, { connectionId: "connection_missing" }),
    );

    expect(refused.code).toBe("resource_not_found");
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses at the preview an account of another executor, with the reason a create gives",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;

      const refused = yield* Effect.flip(
        preview(context, { connectionId: context.other }),
      );

      expect(refused).toMatchObject({
        code: "configuration_invalid",
        message: "The connection is a claude-code account, not codex-cli.",
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);
