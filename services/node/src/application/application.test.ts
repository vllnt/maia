import { randomBytes } from "node:crypto";

import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Ref, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { defaultHeadroomConfig } from "../configuration/index.js";
import { makeJournalReader } from "../events/index.js";
import { projectKnowledgeDeliveryFor } from "../project-knowledge/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import { localNodeErrorResponse } from "../runtime/node-api/request/index.js";
import {
  HostCapacity,
  type HostCapacityFacts,
  makeHeadroom,
  requireHostHeadroom,
} from "../session/admission/index.js";
import {
  reconcileSessionActivations,
  sessionStartRequestDigest,
} from "../session/index.js";
import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
  sessionTestRecordedAt,
} from "../testing/database/index.js";
import { makeWebhooksDatabaseOperations } from "../webhooks/index.js";

import {
  executeSessionPrincipalRequest,
  type SessionPrincipalServices,
} from "./session-request/index.js";
import {
  driver,
  launched,
  launchedCodingLead,
  sessionOf,
  setGuards,
  startedChild,
} from "./testing/orchestrator.js";
import {
  registerOtherProject,
  registerOtherWorkspace,
  sessionPrincipalFixture,
  sessionPrincipalFixtureWithHeadroom,
} from "./testing/session-principal.js";

type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

const CODING_WORKTREE = { baseRef: "main" } as const;

const errorOf = (effect: Effect.Effect<unknown, { readonly code: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

/** A top-level orchestrator the operator creates in its own worktree, owned by `owner`. */
const createManager = (
  fixture: Fixture,
  input: { readonly commandId: string; readonly connectionId: string },
) =>
  fixture.operator({
    method: "session.create",
    parameters: {
      commandId: input.commandId,
      connectionId: input.connectionId,
      expectedRevision: "0",
      labels: { owner: "ana" },
      role: "orchestrator",
      workspaceId: fixture.workspaceId,
      worktree: CODING_WORKTREE,
    },
  });

describe("a manager Session's worktree", () => {
  it.effect(
    "discards the provisioned worktree when MCP selection is refused",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        const code = yield* errorOf(
          fixture.operator({
            method: "session.create",
            parameters: {
              commandId: "command_unknown_mcp",
              connectionId,
              expectedRevision: "0",
              mcpServers: ["missing"],
              role: "worker",
              workspaceId: fixture.workspaceId,
              worktree: CODING_WORKTREE,
            },
          }),
        );
        expect(code).toBe("configuration_invalid");
        expect(fixture.worktrees.created).toHaveLength(1);
        expect(fixture.worktrees.discarded).toEqual([fixture.workspaceId]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "is not provisioned for a manager create the taken slot refuses",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        yield* createManager(fixture, {
          commandId: "command_manager_1",
          connectionId,
        });
        const code = yield* errorOf(
          createManager(fixture, {
            commandId: "command_manager_2",
            connectionId,
          }),
        );
        expect(code).toBe("manager_exists");
        expect(
          fixture.worktrees.created.map(({ commandId }) => commandId),
        ).toEqual(["command_manager_1"]);
        expect(fixture.worktrees.discarded).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers an identical create that missed the receipt with that receipt",
    () =>
      Effect.gen(function* () {
        const calls = { count: 0 };
        const gate = yield* Deferred.make<true>();
        const fixture = yield* sessionPrincipalFixtureWithHeadroom(
          Effect.suspend(() => {
            calls.count += 1;
            return calls.count === 2 ? Deferred.await(gate) : Effect.void;
          }),
        );
        const connectionId = yield* fixture.connection(3);
        const identical = createManager(fixture, {
          commandId: "command_manager_same",
          connectionId,
        }).pipe(
          Effect.map((result) => ("delivery" in result ? result.delivery : "")),
        );
        const racing = yield* Effect.forkChild(
          Effect.all([identical, identical], { concurrency: "unbounded" }),
        );
        yield* Effect.forEach(
          Array.from({ length: 50 }),
          () => Effect.yieldNow,
        );
        yield* Deferred.succeed(gate, true);
        const deliveries = yield* Fiber.join(racing);
        expect(deliveries.toSorted()).toEqual(["duplicate", "new"]);
        expect(fixture.worktrees.created).toHaveLength(1);
        expect(fixture.worktrees.discarded).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "is removed when a racing create takes the slot after the check",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        const gate = yield* Deferred.make<true>();
        fixture.worktrees.holds.set("command_race_a", Deferred.await(gate));
        fixture.worktrees.holds.set("command_race_b", Deferred.await(gate));
        const race = yield* Effect.forkChild(
          Effect.forEach(
            ["command_race_a", "command_race_b"],
            (commandId) =>
              createManager(fixture, { commandId, connectionId }).pipe(
                Effect.map(() => "created"),
                Effect.catch((error) => Effect.succeed(error.code)),
              ),
            { concurrency: "unbounded" },
          ),
        );
        yield* Effect.forEach(
          Array.from({ length: 50 }),
          () => Effect.yieldNow,
        );
        yield* Deferred.succeed(gate, true);
        const outcomes = yield* Fiber.join(race);
        expect(fixture.worktrees.created).toHaveLength(2);
        expect(outcomes.toSorted()).toEqual(["created", "manager_exists"]);
        expect(fixture.worktrees.discarded).toEqual([fixture.workspaceId]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "is not provisioned for a Session that takes the manager role by default, with an owner label, when the slot is taken (D-480)",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        yield* createManager(fixture, {
          commandId: "command_manager_1",
          connectionId,
        });
        const code = yield* errorOf(
          fixture.operator({
            method: "session.create",
            parameters: {
              commandId: "command_implied_manager",
              connectionId,
              expectedRevision: "0",
              labels: { owner: "ana" },
              workspaceId: fixture.workspaceId,
              worktree: CODING_WORKTREE,
            },
          }),
        );
        expect(code).toBe("manager_exists");
        expect(
          fixture.worktrees.created.map(({ commandId }) => commandId),
        ).toEqual(["command_manager_1"]);
        expect(fixture.worktrees.discarded).toEqual([]);
      }).pipe(Effect.scoped),
  );
});

/** A person's Session with no role or worktree: an orchestrator that reads (D-480), running with its own credential. */
const readingOrchestrator = (fixture: Fixture, connectionId: string) =>
  Effect.gen(function* () {
    const created = yield* fixture.operator({
      method: "session.create",
      parameters: {
        commandId: "command_reading_lead",
        connectionId,
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Expected creation.");
    fixture.run(created.session.id);
    return yield* fixture.launch(created.session.id);
  });

describe("a child's access never exceeds its parent's (D-480)", () => {
  it.effect(
    "refuses a reading orchestrator's coding child before any worktree, naming the next step, and admits its reading child",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        const lead = yield* readingOrchestrator(fixture, connectionId);
        const drive = driver(fixture, lead);
        const refused = yield* Effect.flip(
          drive.create("command_coding_child", {
            connectionId,
            worktree: CODING_WORKTREE,
          }),
        );
        expect(refused).toMatchObject({
          code: "session_spawn_wider",
          message: expect.stringMatching(
            /only reads.*cannot create a child that writes.*person can start a coding Session/su,
          ),
          retryable: false,
        });
        expect(fixture.worktrees.created).toEqual([]);
        expect(count(fixture, "SELECT COUNT(*) AS count FROM sessions")).toBe(
          1,
        );
        const reading = yield* drive.create("command_reading_child", {
          connectionId,
        });
        expect(reading.id).toMatch(/^session_/u);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a coding orchestrator create coding and reading children",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launchedCodingLead(
          fixture,
          "command_lead",
          connectionId,
        );
        const drive = driver(fixture, lead);
        yield* drive.create("command_coding_child", {
          connectionId,
          worktree: CODING_WORKTREE,
        });
        yield* drive.create("command_reading_child", { connectionId });
        expect(
          fixture.worktrees.created.map(({ commandId }) => commandId),
        ).toEqual(["command_lead", "command_coding_child"]);
      }).pipe(Effect.scoped),
  );
});

it.effect(
  "reconciles every uncertain launch above the old cap, even after lowering admission",
  () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const connectionId = yield* node.connection(64);
      const ids = yield* Effect.forEach(
        Array.from({ length: 12 }, (_, n) => n),
        (n) =>
          Effect.gen(function* () {
            const created = yield* node.operator({
              method: "session.create",
              parameters: {
                commandId: `recovery_create_${String(n)}`,
                connectionId,
                expectedRevision: "0",
                workspaceId: node.workspaceId,
              },
            });
            if (created.method !== "session.create")
              return yield* Effect.die("Expected creation.");
            const parameters = {
              commandId: `recovery_start_${String(n)}`,
              expectedRevision: created.session.revision,
              sessionId: created.session.id,
            };
            yield* node.database.startSession({
              actorId: "actor_local_user",
              parameters,
              requestDigest: sessionStartRequestDigest(parameters),
            });
            yield* node.database.claimQueuedSessionActivation(
              created.session.id,
            );
            return created.session.id;
          }),
      );
      yield* reconcileSessionActivations({
        database: {
          ...node.database,
          admissionCaps: {
            defaultAccountSessions: 2,
            maximumActiveSessions: 1,
          },
        },
        inspector: RepositoryInspector.of({
          inspect: () => Effect.die("Unexpected inspection."),
          revalidate: () =>
            Effect.die("Uncertain launches must never restart."),
        }),
        runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: "/runtime" },
      });
      const sessions = yield* Effect.forEach(ids, node.database.showSession);
      expect(sessions.map(({ session }) => session.state)).toEqual(
        Array.from({ length: 12 }, () => "failed"),
      );
      expect(
        yield* node.database.listSessionActivations("launching", 64),
      ).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.succeed(CurrentNodeSettings, {
          ...defaultNodeSettings,
          maxActiveSessions: 12,
        }),
      ),
      Effect.scoped,
    ),
);

const healthy: HostCapacityFacts = {
  diskFreePercent: 10,
  loadPerCpu: 1,
  memoryAvailablePercent: 10,
};
const routineId = `routine_${"r".repeat(32)}`;

const fixture = Effect.gen(function* () {
  const facts = yield* Ref.make(healthy);
  const headroom = requireHostHeadroom(defaultHeadroomConfig).pipe(
    Effect.provide(Layer.succeed(HostCapacity, { read: Ref.get(facts) })),
  );
  const node = yield* sessionPrincipalFixtureWithHeadroom(headroom);
  const connectionId = yield* node.connection(2);
  return {
    ...node,
    connectionId,
    facts,
    snapshot: () => ({
      events: node.raw
        .prepare("SELECT * FROM domain_events ORDER BY event_id")
        .all(),
      launches: node.executors.launched.length,
      receipts: node.raw
        .prepare("SELECT * FROM command_receipts ORDER BY receipt_id")
        .all(),
      sessions: node.raw
        .prepare("SELECT * FROM sessions ORDER BY session_id")
        .all(),
      stops: node.executors.stopped.length,
      worktrees: node.worktrees.created.length,
    }),
  };
});

describe("Session headroom at the control boundary", () => {
  (
    [
      ["cpu", { ...healthy, loadPerCpu: 2 }],
      ["memory", { ...healthy, memoryAvailablePercent: 9 }],
      ["disk", { ...healthy, diskFreePercent: 9 }],
    ] as const
  ).forEach(([resource, low]) => {
    it.effect(
      `refuses ${resource} on create, start and resume before side effects, preserving receipt replay`,
      () =>
        Effect.gen(function* () {
          const node = yield* fixture;
          const create = {
            method: "session.create",
            parameters: {
              commandId: "headroom_create",
              connectionId: node.connectionId,
              expectedRevision: "0",
              workspaceId: node.workspaceId,
            },
          } as const;
          yield* Ref.set(node.facts, low);
          const beforeCreate = node.snapshot();
          const refusal = yield* Effect.flip(node.operator(create));
          expect(refusal).toMatchObject({
            code: "saturated",
            message: expect.stringContaining(resource),
          });
          expect(localNodeErrorResponse(refusal).payload).toEqual({
            error: {
              code: "saturated",
              message: refusal.message,
              resource,
              retryable: true,
              saturation: "host",
            },
            ok: false,
          });
          expect(node.snapshot()).toEqual(beforeCreate);
          const worktreeDenied = {
            ...create,
            parameters: {
              ...create.parameters,
              commandId: "headroom_worktree",
              worktree: { baseRef: "main" },
            },
          } as const;
          expect(
            yield* Effect.flip(node.operator(worktreeDenied)),
          ).toMatchObject({ code: "saturated" });
          expect(node.snapshot()).toEqual(beforeCreate);
          yield* Ref.set(node.facts, healthy);
          const created = yield* node.operator(create);
          if (created.method !== "session.create")
            return yield* Effect.die("Expected creation.");
          yield* Ref.set(node.facts, low);
          expect(yield* node.operator(create)).toMatchObject({
            delivery: "duplicate",
            session: { id: created.session.id },
          });
          const start = {
            method: "session.start",
            parameters: {
              commandId: "headroom_start",
              expectedRevision: created.session.revision,
              sessionId: created.session.id,
            },
          } as const;
          const beforeStart = node.snapshot();
          expect(yield* Effect.flip(node.operator(start))).toMatchObject({
            code: "saturated",
            resource,
            saturation: "host",
          });
          expect(node.snapshot()).toEqual(beforeStart);
          yield* Ref.set(node.facts, healthy);
          yield* node.operator(start);
          const running = yield* node.database.showSession(created.session.id);
          yield* node.operator({
            method: "session.stop",
            parameters: {
              commandId: "headroom_stop",
              expectedRevision: running.session.revision,
              sessionId: created.session.id,
            },
          });
          const stopped = yield* node.database.showSession(created.session.id);
          const resume = {
            method: "session.resume",
            parameters: {
              commandId: "headroom_resume",
              expectedRevision: stopped.session.revision,
              sessionId: created.session.id,
            },
          } as const;
          yield* Ref.set(node.facts, low);
          const beforeResume = node.snapshot();
          expect(yield* Effect.flip(node.operator(resume))).toMatchObject({
            code: "saturated",
            resource,
            saturation: "host",
          });
          expect(node.snapshot()).toEqual(beforeResume);
          yield* Ref.set(node.facts, healthy);
          yield* node.operator(resume);
          yield* Ref.set(node.facts, low);
          expect(yield* node.operator(resume)).toMatchObject({
            delivery: "duplicate",
          });
          expect(yield* node.operator(start)).toMatchObject({
            delivery: "duplicate",
          });
        }).pipe(Effect.scoped),
    );
  });
  it.effect("scheduled creation and start use the same gate", () =>
    Effect.gen(function* () {
      const node = yield* fixture;
      const scope = { projectId: node.projectId, routineId };
      const create = {
        method: "session.create",
        parameters: {
          commandId: "scheduled_create",
          connectionId: node.connectionId,
          expectedRevision: "0",
          workspaceId: node.workspaceId,
        },
      } as const;
      yield* Ref.set(node.facts, { ...healthy, diskFreePercent: 9 });
      const before = node.snapshot();
      expect(yield* Effect.flip(node.asRoutine(scope, create))).toMatchObject({
        code: "saturated",
        resource: "disk",
        saturation: "host",
      });
      expect(node.snapshot()).toEqual(before);
      yield* Ref.set(node.facts, healthy);
      const created = yield* node.asRoutine(scope, create);
      if (created.method !== "session.create")
        return yield* Effect.die("Expected scheduled creation.");
      const start = {
        method: "session.start",
        parameters: {
          commandId: "scheduled_start",
          expectedRevision: created.session.revision,
          sessionId: created.session.id,
        },
      } as const;
      yield* Ref.set(node.facts, { ...healthy, memoryAvailablePercent: 9 });
      const beforeStart = node.snapshot();
      expect(
        yield* Effect.flip(
          node.asRoutine({ ...scope, sessionId: created.session.id }, start),
        ),
      ).toMatchObject({ code: "saturated" });
      expect(node.snapshot()).toEqual(beforeStart);
      yield* Ref.set(node.facts, healthy);
      expect(
        yield* node.asRoutine(
          { ...scope, sessionId: created.session.id },
          start,
        ),
      ).toMatchObject({ delivery: "new", method: "session.start" });
    }).pipe(Effect.scoped),
  );
});

const memoryCrossing = (change: {
  readonly availablePercent: number;
  readonly level: string;
  readonly previousLevel: string;
  readonly thresholdPercent: number;
}) => ({ kind: "node.memory.changed", payload: change });

/**
 * The guard on a forced memory reading, journaling through the Node's own
 * operation and read back through the public event reader.
 */
describe("memory pressure events in the monitoring stream", () => {
  it.effect(
    "journals one public event per crossing, and refuses new work between",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const operations = makeWebhooksDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        const memory = yield* Ref.make(60);
        const { memory: turn, session } = yield* makeHeadroom(
          defaultHeadroomConfig,
          Layer.succeed(HostCapacity, {
            read: Ref.get(memory).pipe(
              Effect.map((memoryAvailablePercent) => ({
                diskFreePercent: 50,
                loadPerCpu: 0.1,
                memoryAvailablePercent,
              })),
            ),
          }),
          operations.recordMemoryChanged,
        );
        const reader = makeJournalReader({
          database,
          key: Effect.succeed(randomBytes(32)),
        });
        const streamed = Effect.gen(function* () {
          const page = yield* reader.read({ kinds: ["node.memory.changed"] });
          if (page.status !== "ok") throw new Error("The read must be a page.");
          return page.events.map(({ kind, payload }) => ({ kind, payload }));
        });

        yield* Effect.all([session, turn]);
        expect(yield* streamed).toEqual([]);

        yield* Ref.set(memory, 15);
        yield* Effect.all([session, turn, session]);
        yield* Ref.set(memory, 6);
        expect(yield* Effect.flip(session)).toMatchObject({
          code: "saturated",
        });
        expect(yield* Effect.flip(turn)).toMatchObject({
          code: "saturated",
          resource: "memory",
          saturation: "host",
        });
        yield* Effect.flip(turn);
        yield* Ref.set(memory, 70);
        yield* Effect.all([session, turn]);

        expect(yield* streamed).toEqual([
          memoryCrossing({
            availablePercent: 15,
            level: "warn",
            previousLevel: "ok",
            thresholdPercent: 20,
          }),
          memoryCrossing({
            availablePercent: 6,
            level: "refuse",
            previousLevel: "warn",
            thresholdPercent: 10,
          }),
          memoryCrossing({
            availablePercent: 70,
            level: "ok",
            previousLevel: "refuse",
            thresholdPercent: 10,
          }),
        ]);
      }),
  );
});

/** A worker Session: created by the operator, running, with the credential its launch got. */
const launchedWorker = (fixture: Fixture, commandId: string) =>
  Effect.gen(function* () {
    const created = yield* fixture.operator({
      method: "session.create",
      parameters: {
        commandId,
        expectedRevision: "0",
        role: "worker",
        workspaceId: fixture.workspaceId,
      },
    });
    const sessionId =
      "session" in created && typeof created.session === "object"
        ? (created.session as { readonly id: string }).id
        : "";
    fixture.run(sessionId);
    return { ...(yield* fixture.launch(sessionId)), sessionId };
  });

const count = (fixture: Fixture, sql: string, ...values: string[]): number =>
  Number(
    (
      fixture.raw.prepare(sql).get(...values) as {
        readonly count: bigint | number;
      }
    ).count,
  );

const storeKnowledge = (
  fixture: Fixture,
  file: {
    readonly content: string;
    readonly path: string;
    readonly projectId: string;
  },
) => {
  fixture.raw
    .prepare(
      `INSERT INTO project_knowledge_files(project_id, path, bytes, sha256, content, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      file.projectId,
      file.path,
      Buffer.byteLength(file.content, "utf8"),
      `sha256:${"0".repeat(64)}`,
      file.content,
      sessionTestRecordedAt,
    );
};

/** The knowledge block the Session's next turn would carry, from the Node's own read. */
const knowledgeInContext = (fixture: Fixture, sessionId: string) =>
  fixture.database
    .readSessionProjectKnowledge(sessionId)
    .pipe(Effect.map((set) => projectKnowledgeDeliveryFor(set)?.block));

/** A child the operator spawned under a worker and started, with its first turn sent; returns that turn's ID. */
const spawnedTurn = (fixture: Fixture, parentSessionId: string) =>
  Effect.gen(function* () {
    const preview = yield* fixture.operator({
      method: "session.spawn.preview",
      parameters: {
        commandId: "command_spawned",
        executor: "codex-cli",
        parent: {
          children: { live: 0, total: 0 },
          depth: 0,
          role: "worker",
          sessionId: parentSessionId,
        },
        workspaceId: fixture.workspaceId,
      },
    });
    if (preview.method !== "session.spawn.preview")
      return yield* Effect.die("A spawn preview was expected.");
    const { method: _preview, ...confirmation } = preview;
    const spawned = yield* fixture.operator({
      method: "session.spawn.confirm",
      parameters: confirmation,
    });
    if (spawned.method !== "session.spawn.confirm")
      return yield* Effect.die("A spawn confirmation was expected.");
    const sessionId = spawned.session.id;
    yield* fixture.operator({
      method: "session.start",
      parameters: {
        commandId: "command_spawned_start",
        expectedRevision: spawned.session.revision,
        sessionId,
      },
    });
    const { revision } = sessionOf({
      result: yield* fixture.operator({
        method: "session.show",
        parameters: { sessionId },
      }),
    });
    const sent = yield* fixture.operator({
      method: "turn.send",
      parameters: {
        commandId: "command_spawned_turn",
        expectedRevision: revision,
        input: { text: "Begin.", type: "text" },
        sessionId,
      },
    });
    if (sent.method !== "turn.send")
      return yield* Effect.die("A sent turn was expected.");
    return sent.turn.id;
  });

describe("a worker Session woken by a child spawned under it", () => {
  it.effect(
    "reads that child's turns, and refuses any other Session's turn alike",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3);
        const worker = yield* launched(fixture, "command_worker");
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const own = yield* spawnedTurn(fixture, worker.sessionId);
        const foreign = yield* startedChild(fixture, lead, {
          connectionId,
          name: "foreign",
        });
        const show = (turnId: string) =>
          fixture.asSession(worker.credential, {
            method: "turn.show",
            parameters: { turnId },
          });
        expect(yield* show(own)).toMatchObject({
          ok: true,
          result: { method: "turn.show", turn: { id: own } },
        });
        expect(
          yield* Effect.forEach([foreign, "turn_unknown"], (turnId) =>
            errorOf(show(turnId)),
          ),
        ).toEqual(["role_denied", "role_denied"]);
      }).pipe(Effect.scoped),
  );
});

describe("a worker Session and Project knowledge", () => {
  it.effect(
    "carries a fact of a set under the context size in its turn and finds it through search",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launchedWorker(fixture, "command_worker");
        storeKnowledge(fixture, {
          content: "The launch code is Hawthorn.",
          path: "ops/launch.md",
          projectId: fixture.projectId,
        });
        expect(yield* knowledgeInContext(fixture, worker.sessionId)).toContain(
          "The launch code is Hawthorn.",
        );
        expect(
          yield* fixture.asSession(worker.credential, {
            method: "project.knowledge.search",
            parameters: { query: "hawthorn" },
          }),
        ).toMatchObject({
          ok: true,
          result: {
            hits: [{ path: "ops/launch.md" }],
            method: "project.knowledge.search",
            projectId: fixture.projectId,
          },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "finds through search a fact beyond the context size, which its turn does not carry",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launchedWorker(fixture, "command_worker");
        storeKnowledge(fixture, {
          content: "filler ".repeat(1200),
          path: "ops/early.md",
          projectId: fixture.projectId,
        });
        storeKnowledge(fixture, {
          content: `${"filler ".repeat(1200)}\nThe vault code is Juniper.`,
          path: "ops/late.md",
          projectId: fixture.projectId,
        });
        expect(
          yield* knowledgeInContext(fixture, worker.sessionId),
        ).toBeUndefined();
        expect(
          yield* fixture.asSession(worker.credential, {
            method: "project.knowledge.search",
            parameters: { query: "juniper" },
          }),
        ).toMatchObject({
          ok: true,
          result: { hits: [{ path: "ops/late.md" }] },
        });
      }).pipe(Effect.scoped),
  );

  it.effect("finds a fact in the knowledge of its own Project", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const worker = yield* launchedWorker(fixture, "command_worker");
      storeKnowledge(fixture, {
        content: "The launch code is Hawthorn.",
        path: "ops/launch.md",
        projectId: fixture.projectId,
      });
      expect(
        yield* fixture.asSession(worker.credential, {
          method: "project.knowledge.search",
          parameters: { query: "hawthorn" },
        }),
      ).toMatchObject({
        ok: true,
        result: {
          hits: [{ path: "ops/launch.md" }],
          method: "project.knowledge.search",
          projectId: fixture.projectId,
        },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("gets no hit for a fact that only another Project holds", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const worker = yield* launchedWorker(fixture, "command_worker");
      seedSessionTestProject(fixture.raw, "project_elsewhere");
      storeKnowledge(fixture, {
        content: "The vault code is Juniper.",
        path: "secret.md",
        projectId: "project_elsewhere",
      });
      expect(
        yield* fixture.asSession(worker.credential, {
          method: "project.knowledge.search",
          parameters: { query: "juniper" },
        }),
      ).toMatchObject({ ok: true, result: { hits: [] } });
      expect(
        yield* knowledgeInContext(fixture, worker.sessionId),
      ).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a search that names another Project and accepts its own",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launchedWorker(fixture, "command_worker");
        storeKnowledge(fixture, {
          content: "hawthorn grows",
          path: "a.md",
          projectId: fixture.projectId,
        });
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "project.knowledge.search",
              parameters: { projectId: "project_elsewhere", query: "hawthorn" },
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* fixture.asSession(worker.credential, {
            method: "project.knowledge.search",
            parameters: { projectId: fixture.projectId, query: "hawthorn" },
          }),
        ).toMatchObject({ ok: true, result: { hits: [{ path: "a.md" }] } });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves every operation that changes or lists knowledge to the operator",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launchedWorker(fixture, "command_worker");
        const { projectId } = fixture;
        const sha256 = `sha256:${"a".repeat(64)}`;
        const denied = yield* Effect.forEach(
          [
            { method: "project.knowledge.list", parameters: { projectId } },
            {
              method: "project.knowledge.add.preview",
              parameters: {
                commandId: "command_add",
                expectedRevision: "0",
                files: [{ bytes: 1, path: "a.md", sha256 }],
                projectId,
              },
            },
            {
              method: "project.knowledge.add.chunk",
              parameters: {
                commandId: "command_add",
                data: "YQ==",
                offset: 0,
                path: "a.md",
                projectId,
                sha256,
              },
            },
            {
              method: "project.knowledge.add.commit",
              parameters: { commandId: "command_add", projectId },
            },
            {
              method: "project.knowledge.remove.preview",
              parameters: {
                commandId: "command_remove",
                expectedRevision: "0",
                paths: ["a.md"],
                projectId,
              },
            },
          ] as const,
          (payload) => errorOf(fixture.asSession(worker.credential, payload)),
        );
        expect(denied).toEqual(Array.from({ length: 5 }).fill("role_denied"));
        expect(
          count(
            fixture,
            "SELECT COUNT(*) AS count FROM project_knowledge_uploads",
          ),
        ).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the operator from searching as a Session of no Project",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        expect(
          yield* errorOf(
            fixture.operator({
              method: "project.knowledge.search",
              parameters: { query: "hawthorn" },
            }),
          ),
        ).toBe("authentication_failed");
      }).pipe(Effect.scoped),
  );
});

const unused = () => Effect.die("This list touches no other service.");

describe("a Session principal's Project list", () => {
  const held = {
    heldTaskCount: 1,
    heldTasks: [
      {
        claimedAt: "2026-11-23T09:00:00.000Z",
        id: "task_01",
        leaseExpiresAt: "2026-11-23T09:05:00.000Z",
        state: "claimed" as const,
        title: "Fix the login.",
      },
    ],
  };
  const listed = (id: string, workspaceId: string) => ({
    createdAt: "2026-11-23T09:00:00.000Z",
    id,
    projectId: "project_01",
    revision: "2",
    schemaVersion: 4 as const,
    state: "running" as const,
    updatedAt: "2026-11-23T09:00:00.000Z",
    workspaceId,
    workspaceRevision: "1",
  });

  it.effect(
    "carries the held tasks of its own Workspace's Sessions and of no other",
    () =>
      Effect.gen(function* () {
        const result = yield* executeSessionPrincipalRequest(
          {
            approvals: {} as never,
            background: {} as never,
            board: {} as never,
            capsAdmitChild: unused,
            createChild: unused,
            driveChild: unused,
            goals: {} as never,
            mailbox: {} as never,
            pages: {} as never,
            postToInbox: unused,
            previewSuccessor: unused,
            propose: unused,
            readLineage: unused,
            readRoutines: unused,
            readSubtree: unused,
            readToolSelection: unused,
            searchProjectKnowledge: unused,
            searchSessions: unused,
            secretRecords: {} as never,
            sessions: {
              heldTasks: (sessionIds) =>
                Effect.succeed(new Map(sessionIds.map((id) => [id, held]))),
              listSessions: () =>
                Effect.succeed({
                  items: [
                    listed("session_mine", "workspace_01"),
                    listed("session_sibling", "workspace_02"),
                  ],
                  method: "session.list" as const,
                }),
            },
            showProjectGuard: unused,
            showSession: unused,
            showTurn: unused,
            steerGoal: unused,
            triggers: {} as never,
          },
          {
            credentialId: "credential_01",
            depth: 0,
            expiresAt: "2026-11-23T10:00:00.000Z",
            issuedAt: "2026-11-23T09:00:00.000Z",
            projectId: "project_01",
            role: "worker",
            sessionId: "session_mine",
            workspaceId: "workspace_01",
          },
          { method: "session.list", parameters: {} },
        );
        if (result.method !== "session.list")
          return yield* Effect.die("Expected a Session list.");
        expect(
          result.items.map((session) => [
            session.id,
            session.heldTaskCount,
            session.heldTasks?.length,
          ]),
        ).toEqual([
          ["session_mine", 1, 1],
          ["session_sibling", undefined, undefined],
        ]);
      }),
  );
});

const ROUTINE_ID = `routine_${"a".repeat(32)}`;
const ROUTINE_PRINCIPAL = {
  credentialId: "credential_01",
  depth: 0,
  expiresAt: "2026-11-23T10:00:00.000Z",
  issuedAt: "2026-11-23T09:00:00.000Z",
  projectId: "project_01",
  role: "worker" as const,
  sessionId: "session_mine",
  workspaceId: "workspace_01",
};
const fakeServices = (
  overrides: Partial<SessionPrincipalServices>,
): SessionPrincipalServices => ({
  approvals: {} as never,
  background: {} as never,
  board: {} as never,
  capsAdmitChild: unused,
  createChild: unused,
  driveChild: unused,
  goals: {} as never,
  mailbox: {} as never,
  pages: {} as never,
  postToInbox: unused,
  previewSuccessor: unused,
  propose: unused,
  readLineage: unused,
  readRoutines: unused,
  readSubtree: unused,
  readToolSelection: unused,
  searchProjectKnowledge: unused,
  searchSessions: unused,
  secretRecords: {} as never,
  sessions: {} as never,
  showProjectGuard: unused,
  showSession: unused,
  showTurn: unused,
  steerGoal: unused,
  triggers: {} as never,
  ...overrides,
});

describe("a Session principal's routine reads", () => {
  it.effect("refuse a Session with no Project before any read", () =>
    Effect.gen(function* () {
      const refusal = yield* Effect.flip(
        executeSessionPrincipalRequest(
          fakeServices({}),
          { ...ROUTINE_PRINCIPAL, projectId: "" },
          { method: "routine.list", parameters: { limit: 10 } },
        ),
      );
      expect(refusal).toMatchObject({
        code: "role_denied",
        message: expect.stringContaining("has no resolved Project scope."),
      });
    }),
  );

  it.effect("read the runs of the routine the Session proved its own", () =>
    Effect.gen(function* () {
      const asked: unknown[] = [];
      yield* executeSessionPrincipalRequest(
        fakeServices({
          readRoutines: (_actorId, request) => {
            asked.push(request);
            return request.method === "routine.show"
              ? Effect.succeed({
                  fires: [],
                  method: "routine.show",
                  routine: { template: { projectId: "project_01" } },
                } as never)
              : Effect.succeed({ items: [], method: "routine.runs" } as never);
          },
        }),
        ROUTINE_PRINCIPAL,
        {
          method: "routine.runs",
          parameters: { limit: 5, routineId: ROUTINE_ID },
        },
      );
      expect(asked).toEqual([
        { method: "routine.show", parameters: { routineId: ROUTINE_ID } },
        {
          method: "routine.runs",
          parameters: { limit: 5, routineId: ROUTINE_ID },
        },
      ]);
    }),
  );
});

describe("a Session principal's secret request", () => {
  it.effect(
    "is refused with its own reason on a Node with no secret store, and posts no card",
    () =>
      Effect.gen(function* () {
        const posted: unknown[] = [];
        const refusal = yield* Effect.flip(
          executeSessionPrincipalRequest(
            fakeServices({
              secretRecords: {
                request: (asker: unknown) => {
                  posted.push(asker);
                  return unused();
                },
              } as never,
            }),
            ROUTINE_PRINCIPAL,
            {
              method: "secret.request",
              parameters: { commandId: "command_ask", name: "deploy_key" },
            },
          ),
        );
        expect(refusal).toMatchObject({
          code: "configuration_invalid",
          message: expect.stringContaining("This Node has no secret store"),
        });
        expect(refusal.message).not.toContain("owner-only files");
        expect(posted).toEqual([]);
      }),
  );
});

/** Each child an orchestrator creates, with the account and model it names. */
const CHILDREN = [
  ["command_codex_child", "codex-cli", "gpt-5.5"],
  ["command_claude_child", "claude-code", "sonnet"],
] as const;

describe("an orchestrator Session's children that name a model", () => {
  it.effect(
    "creates a Codex and a Claude Code child that each run the model it names",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        yield* Effect.forEach(CHILDREN, ([commandId, executor, model]) =>
          Effect.gen(function* () {
            const connectionId = yield* fixture.connection(3, { executor });
            const child = yield* driver(fixture, lead).create(commandId, {
              connectionId,
              model,
            });
            const shown = yield* fixture.asSession(lead.credential, {
              method: "session.show",
              parameters: { sessionId: child.id },
            });
            expect(shown).toMatchObject({
              ok: true,
              result: {
                session: {
                  executor: { connectionId, kind: executor, model },
                  parentSessionId: lead.sessionId,
                },
              },
            });
          }),
        );
      }).pipe(Effect.scoped),
  );
});

/** A routine of `projectId`, created and confirmed as the person at the Node. */
const createRoutine = (fixture: Fixture, projectId: string, name: string) =>
  Effect.gen(function* () {
    const template = { executor: "claude-code", projectId, prompt: name };
    const schedule = { expression: "0 9 * * *", timezone: "UTC" };
    const preview = yield* fixture.operator({
      method: "routine.create.preview",
      parameters: { commandId: `command_${name}`, name, schedule, template },
    });
    if (preview.method !== "routine.create.preview")
      return yield* Effect.die("not a routine preview");
    const confirmed = yield* fixture.operator({
      method: "routine.create.confirm",
      parameters: {
        commandId: preview.commandId,
        inputDigest: preview.inputDigest,
        name,
        proof: preview.proof,
        schedule: preview.schedule,
        template: preview.template,
      },
    });
    if (confirmed.method !== "routine.create.confirm")
      return yield* Effect.die("not a routine confirmation");
    return confirmed.routine.id;
  });

/** Two routines, one of the worker's Project and one of another, and a running worker. */
const routinesFixture = Effect.gen(function* () {
  const fixture = yield* sessionPrincipalFixture;
  const otherProjectId = yield* registerOtherProject(fixture.database);
  const own = yield* createRoutine(fixture, fixture.projectId, "own-digest");
  const other = yield* createRoutine(fixture, otherProjectId, "other-digest");
  const worker = yield* launched(fixture, "command_routine_worker");
  const asWorker = (request: Parameters<Fixture["asSession"]>[1]) =>
    fixture.asSession(worker.credential, request);
  /** The refusal of a request the Node turns down. */
  const refusalOf = (request: Parameters<Fixture["asSession"]>[1]) =>
    Effect.flip(asWorker(request));
  return { asWorker, other, otherProjectId, own, refusalOf };
});

const denied = (reason: string) => ({
  code: "role_denied",
  message: expect.stringContaining(reason),
});

describe("a Session reads its own Project's routines", () => {
  it.effect("lists the routines of its own Project alone", () =>
    Effect.gen(function* () {
      const { asWorker, otherProjectId, own, refusalOf } =
        yield* routinesFixture;
      const listed = yield* asWorker({
        method: "routine.list",
        parameters: { limit: 10 },
      });
      expect(listed).toMatchObject({
        ok: true,
        result: { items: [{ id: own }], method: "routine.list" },
      });
      expect(
        yield* refusalOf({
          method: "routine.list",
          parameters: { limit: 10, projectId: otherProjectId },
        }),
      ).toMatchObject(denied("its own Project's routines only"));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "shows and lists the runs of its own Project's routine, and no other",
    () =>
      Effect.gen(function* () {
        const { asWorker, other, own, refusalOf } = yield* routinesFixture;
        expect(
          yield* asWorker({
            method: "routine.show",
            parameters: { routineId: own },
          }),
        ).toMatchObject({
          ok: true,
          result: { method: "routine.show", routine: { id: own } },
        });
        expect(
          yield* asWorker({
            method: "routine.runs",
            parameters: { limit: 10, routineId: own },
          }),
        ).toMatchObject({
          ok: true,
          result: { items: [], method: "routine.runs" },
        });
        const refusals = yield* Effect.forEach(
          [
            { method: "routine.show", parameters: { routineId: other } },
            {
              method: "routine.show",
              parameters: { routineId: `routine_${"0".repeat(32)}` },
            },
            {
              method: "routine.runs",
              parameters: { limit: 10, routineId: other },
            },
            { method: "routine.runs", parameters: { limit: 10 } },
          ] as const,
          refusalOf,
        );
        expect(refusals).toMatchObject([
          denied("its own Project's routines only"),
          denied("its own Project's routines only"),
          denied("its own Project's routines only"),
          denied("one routine of its own Project at a time"),
        ]);
      }).pipe(Effect.scoped),
  );
});

const PROPOSED = {
  confirmation: { by: "person", itemId: "inbox_01" },
  preview: {
    expiresAt: "2026-11-24T09:00:00.000Z",
    input: { commandId: "command_01" },
    requestDigest: "sha256:01",
  },
} as never;

describe("a Session's fork proposal", () => {
  it.effect(
    "pins the turn its preview took, so a newer turn cannot change what the person confirms",
    () =>
      Effect.gen(function* () {
        const stored: unknown[] = [];
        const answer = yield* executeSessionPrincipalRequest(
          fakeServices({
            previewSuccessor: () =>
              Effect.succeed({
                method: "session.fork.preview",
                turnId: "turn_newest",
              } as never),
            propose: (proposal) => {
              stored.push(proposal);
              return Effect.succeed(PROPOSED);
            },
          }),
          ROUTINE_PRINCIPAL,
          {
            method: "session.fork.preview",
            parameters: {
              commandId: "command_fork",
              sessionId: "session_mine",
            },
          },
        );
        expect(stored).toEqual([
          {
            bot: { principalId: "actor_session_mine", role: "session" },
            operation: "session.fork.preview",
            parameters: {
              commandId: "command_fork",
              sessionId: "session_mine",
              turnId: "turn_newest",
            },
          },
        ]);
        expect(answer).toMatchObject({
          commandId: "command_01",
          proposal: { by: "person", itemId: "inbox_01" },
          turnId: "turn_newest",
        });
      }),
  );

  it.effect("stores an orchestrator's proposal for its own child", () =>
    Effect.gen(function* () {
      const operations: string[] = [];
      yield* executeSessionPrincipalRequest(
        fakeServices({
          previewSuccessor: () =>
            Effect.succeed({ method: "session.switch.preview" } as never),
          propose: ({ operation }) => {
            operations.push(operation);
            return Effect.succeed(PROPOSED);
          },
          readLineage: () =>
            Effect.succeed({ parentSessionId: "session_mine" } as never),
        }),
        { ...ROUTINE_PRINCIPAL, role: "orchestrator" },
        {
          method: "session.switch.preview",
          parameters: {
            commandId: "command_switch_child",
            sessionId: "session_child",
            target: { model: "sonnet" },
          },
        },
      );
      expect(operations).toEqual(["session.switch.preview"]);
    }),
  );
});

const sessionCount = (fixture: Fixture) =>
  fixture.raw.prepare("SELECT count(*) AS total FROM sessions").get();

describe("a Session proposes a fork or a switch, and a person confirms it", () => {
  it.effect(
    "stores a switch of itself for its person, runs nothing until the person approves, and names the Session on the receipts",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const created = yield* fixture.operator({
          method: "session.create",
          parameters: {
            commandId: "command_proposing_worker",
            connectionId: yield* fixture.connection(3),
            expectedRevision: "0",
            role: "worker",
            workspaceId: fixture.workspaceId,
          },
        });
        if (created.method !== "session.create")
          return yield* Effect.die("Expected a Session.");
        fixture.run(created.session.id);
        const worker = {
          ...(yield* fixture.launch(created.session.id)),
          sessionId: created.session.id,
        };
        const before = sessionCount(fixture);
        const proposed = yield* fixture.asSession(worker.credential, {
          method: "session.switch.preview",
          parameters: {
            commandId: "command_switch_proposal",
            sessionId: worker.sessionId,
            target: { model: "sonnet" },
          },
        });
        if (
          !proposed.ok ||
          proposed.result.method !== "session.switch.preview" ||
          proposed.result.proposal === undefined
        )
          return yield* Effect.die("Expected a stored proposal.");
        const { commandId, proposal } = proposed.result;
        expect(proposal.by).toBe("person");
        expect(sessionCount(fixture)).toEqual(before);
        expect(commandId).toBe(
          `command_${proposal.itemId.slice("inbox_".length)}`,
        );

        // The proposal outlives the Session's run and its credential.
        const running = yield* fixture.database.showSession(worker.sessionId);
        yield* fixture.operator({
          method: "session.stop",
          parameters: {
            commandId: "command_stop_proposer",
            expectedRevision: running.session.revision,
            sessionId: worker.sessionId,
          },
        });
        const decided = yield* fixture.operator({
          method: "inbox.respond",
          parameters: {
            commandId: "command_person_approves_switch",
            decision: "approve",
            itemId: proposal.itemId,
            requestDigest: proposal.requestDigest,
          },
        });
        const proposedBy = `actor_${worker.sessionId}`;
        expect(decided).toMatchObject({
          confirmation: { principalId: proposedBy, status: "confirmed" },
          executed: { method: "session.create", proposedBy },
        });
        expect(sessionCount(fixture)).toEqual({
          total: (before as { total: number }).total + 1,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a proposal for a Session that is neither itself nor its child, and stores nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const worker = yield* launched(fixture, "command_worker_a");
        const other = yield* launched(fixture, "command_worker_b");
        const refusal = yield* Effect.flip(
          fixture.asSession(worker.credential, {
            method: "session.fork.preview",
            parameters: {
              commandId: "command_fork_other",
              sessionId: other.sessionId,
            },
          }),
        );
        expect(refusal).toMatchObject(
          denied("reaches its own child Sessions only"),
        );
        expect(
          fixture.raw
            .prepare("SELECT count(*) AS total FROM inbox_confirmations")
            .get(),
        ).toEqual({ total: 0 });
      }).pipe(Effect.scoped),
  );
});

const SECRET = "deploy_key";
const SECRET_ORIGIN = "https://api.example.com";

/** The code a Session's call failed with, or `ok` when it succeeded. */
const outcomeOf = (call: Effect.Effect<unknown, { readonly code: string }>) =>
  Effect.match(call, {
    onFailure: ({ code }) => code,
    onSuccess: () => "ok",
  });

/** A person previews and confirms `name` with the scope the preview resolved, or the one they name. */
const setSecret = (
  fixture: Fixture,
  scope: { readonly projectId?: string; readonly workspaceId?: string } = {},
  name = SECRET,
) =>
  Effect.gen(function* () {
    const preview = yield* fixture.operator({
      method: "secret.set.preview",
      parameters: { ...scope, name, origin: SECRET_ORIGIN },
    });
    if (preview.method !== "secret.set.preview")
      return yield* Effect.die("Expected a secret preview.");
    const {
      actorId: _actor,
      issuedAt: _issued,
      method: _method,
      ...confirmed
    } = preview;
    return yield* fixture.operator({
      method: "secret.set.confirm",
      parameters: {
        ...confirmed,
        commandId: `command_secret_set_${name}`,
        secretValue: "fake-value-not-real",
      },
    });
  });

const scopeOf = (fixture: Fixture) => ({
  projectId: fixture.projectId,
  workspaceId: fixture.workspaceId,
});

const askReference = (
  fixture: Fixture,
  session: { credential: Uint8Array },
  name = SECRET,
) =>
  outcomeOf(
    fixture.asSession(session.credential, {
      method: "secret.reference",
      parameters: { name },
    }),
  );

/** The Session posts a `secret_request` card for `SECRET`. */
const askForSecret = (
  fixture: Fixture,
  session: { credential: Uint8Array; sessionId: string },
) =>
  fixture.asSession(session.credential, {
    method: "secret.request",
    parameters: { commandId: `command_ask_${session.sessionId}`, name: SECRET },
  });

/** Moves a created Session into a second Workspace of the fixture's own Project. */
const moveToSiblingWorkspace = (fixture: Fixture, sessionId: string) => {
  fixture.raw
    .prepare(
      `INSERT OR IGNORE INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at)
       VALUES ('workspace_sibling', ?, 'sibling', 'local-main', 'ready', 1, '2026-12-05T10:00:00.000Z', '2026-12-05T10:00:00.000Z')`,
    )
    .run(fixture.projectId);
  fixture.raw.exec("PRAGMA foreign_keys = OFF");
  fixture.raw
    .prepare(
      "UPDATE sessions SET workspace_id = 'workspace_sibling' WHERE session_id = ?",
    )
    .run(sessionId);
  fixture.raw.exec("PRAGMA foreign_keys = ON");
};

/** Gives created Sessions host authority, which a create would have fixed (D-198). */
const grantHostAuthority = (fixture: Fixture, ...sessionIds: string[]) => {
  fixture.raw.exec("DROP TRIGGER IF EXISTS sessions_host_authority_immutable");
  sessionIds.forEach((sessionId) =>
    fixture.raw
      .prepare("UPDATE sessions SET host_authority = 1 WHERE session_id = ?")
      .run(sessionId),
  );
};

/** Moves a Session to a durable state, as its lifecycle would. */
const setState = (fixture: Fixture, sessionId: string, state: string) =>
  fixture.raw
    .prepare(
      "UPDATE sessions SET state = ?, revision = revision + 1 WHERE session_id = ?",
    )
    .run(state, sessionId);

describe("a Session's use of a named secret", () => {
  it.effect(
    "reaches Sessions of the Workspace and Project that asked for it, and no other",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const asker = yield* launched(fixture, "command_asker");
        const sibling = yield* launched(fixture, "command_sibling");
        const elsewhere = yield* registerOtherWorkspace(fixture.database);
        const otherProject = yield* launched(
          { ...fixture, workspaceId: elsewhere },
          "command_other_project",
        );
        const otherWorkspace = yield* launched(
          fixture,
          "command_other_workspace",
        );
        moveToSiblingWorkspace(fixture, otherWorkspace.sessionId);
        yield* fixture.asSession(asker.credential, {
          method: "secret.request",
          parameters: { commandId: "command_ask", name: SECRET },
        });
        yield* setSecret(fixture);
        const outcomes = yield* Effect.forEach(
          [asker, sibling, otherProject, otherWorkspace],
          (session) => askReference(fixture, session),
        );
        expect(outcomes).toEqual([
          "ok",
          "ok",
          "secret_session_refused",
          "secret_session_refused",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reaches no Session when set without a request or a named scope, and the named scope when set with one",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const session = yield* launched(fixture, "command_session");
        yield* setSecret(fixture);
        expect(yield* askReference(fixture, session)).toBe(
          "secret_session_refused",
        );
        const named = yield* sessionPrincipalFixture;
        const inScope = yield* launched(named, "command_in_scope");
        yield* setSecret(named, {
          projectId: named.projectId,
          workspaceId: named.workspaceId,
        });
        expect(yield* askReference(named, inScope)).toBe("ok");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a host-authority Session use the secret it asked for, and refuses it every other secret and every other host Session",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const host = yield* launched(fixture, "command_host");
        const otherHost = yield* launched(fixture, "command_other_host");
        const sandboxed = yield* launched(fixture, "command_sandboxed");
        grantHostAuthority(fixture, host.sessionId, otherHost.sessionId);
        yield* askForSecret(fixture, host);
        yield* setSecret(fixture);
        yield* setSecret(fixture, scopeOf(fixture), "unasked_key");
        expect([
          yield* askReference(fixture, host),
          yield* askReference(fixture, host, "unasked_key"),
          yield* askReference(fixture, otherHost),
          yield* askReference(fixture, sandboxed),
          yield* askReference(fixture, sandboxed, "unasked_key"),
        ]).toEqual([
          "ok",
          "secret_session_refused",
          "secret_session_refused",
          "ok",
          "ok",
        ]);
        const { reference } = (
          (yield* fixture.asSession(host.credential, {
            method: "secret.reference",
            parameters: { name: SECRET },
          })) as { readonly result: { readonly reference: string } }
        ).result;
        const sent = yield* fixture.asSession(host.credential, {
          method: "secret.http",
          parameters: {
            commandId: "command_host_use",
            method: "GET",
            reference,
            url: `${SECRET_ORIGIN}/v1/me`,
          },
        });
        expect(sent).toMatchObject({ result: { name: SECRET, status: 200 } });
        expect(fixture.secretHttp.map(({ url }) => url)).toEqual([
          `${SECRET_ORIGIN}/v1/me`,
        ]);
        expect(
          fixture.raw
            .prepare(
              "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'secret.used'",
            )
            .all()
            .map(({ payload }) => JSON.parse(String(payload)) as unknown),
        ).toEqual([expect.objectContaining({ sessionId: host.sessionId })]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a secret answered after the asking host-authority Session ended unusable to it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const host = yield* launched(fixture, "command_host");
        grantHostAuthority(fixture, host.sessionId);
        yield* askForSecret(fixture, host);
        setState(fixture, host.sessionId, "stopped");
        yield* setSecret(fixture);
        setState(fixture, host.sessionId, "running");
        expect(yield* askReference(fixture, host)).toBe(
          "secret_session_refused",
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a host-authority asker a secret set for another Workspace",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const host = yield* launched(fixture, "command_host");
        const moved = yield* launched(fixture, "command_moved");
        moveToSiblingWorkspace(fixture, moved.sessionId);
        grantHostAuthority(fixture, host.sessionId);
        yield* askForSecret(fixture, host);
        yield* setSecret(fixture, {
          projectId: fixture.projectId,
          workspaceId: "workspace_sibling",
        });
        expect([
          yield* askReference(fixture, host),
          yield* askReference(fixture, moved),
        ]).toEqual(["secret_session_refused", "ok"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a host-authority Session that did not ask a reference and a request, before any value is read or sent",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const host = yield* launched(fixture, "command_host");
        yield* setSecret(fixture, {
          projectId: fixture.projectId,
          workspaceId: fixture.workspaceId,
        });
        grantHostAuthority(fixture, host.sessionId);
        const http = yield* outcomeOf(
          fixture.asSession(host.credential, {
            method: "secret.http",
            parameters: {
              commandId: "command_use",
              method: "GET",
              reference: `secretref_${"a".repeat(64)}`,
              url: `${SECRET_ORIGIN}/v1/me`,
            },
          }),
        );
        expect([yield* askReference(fixture, host), http]).toEqual([
          "secret_session_refused",
          "secret_reference_invalid",
        ]);
        expect(fixture.secretHttp).toEqual([]);
      }).pipe(Effect.scoped),
  );
});
