import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { requirePersonWhilePaused } from "../../../../goal/index.js";
import { claudeCodeRegistration } from "../../../../harness/claude/index.js";
import { codexCliRegistration } from "../../../../harness/codex/index.js";
import type { ExecutorRuntimeService } from "../../../../harness/conversation/index.js";
import {
  type ExecutorRegistration,
  makeExecutorRegistry,
} from "../../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import {
  commitCommand,
  findPersistedCommand,
} from "../../../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../../../testing/database/index.js";
import { testRegistration } from "../../../../testing/fake-runtimes/index.js";
import { makeReadySession } from "../../../../testing/seeds/index.js";
import { makePreviewProofs } from "../../../preview-proof/index.js";
import { showSession } from "../../../storage/index.js";
import {
  acknowledgeTurnInterrupt,
  cancelQueuedTurn,
  claimNextQueuedTurn,
  claimPreparedTurnInterrupt,
  editQueuedTurn,
  fenceTurnInterruptUnknown,
  markTurnRunning,
  prepareTurnInterrupt,
  promoteQueuedTurn,
  readTurnInterrupt,
  readTurnQueue,
  sendTurn,
  settleRuntimeTurnInterrupt,
  settleTurnInterrupt,
  showTurn,
  turnCancelRequestDigest,
} from "../../storage/index.js";
import {
  executeTurnRequest,
  sendTurnRequest,
  type TurnRequestServices,
} from "../index.js";

type Steer = Parameters<ExecutorRuntimeService["steerRunningTurn"]>[0];

type World = {
  /** What the Session's executor declares; a steer makes `now` take the native path. */
  readonly capabilities: Parameters<typeof testRegistration>[2];
  /** A real executor's registration over the test runtime, in place of a test one with `capabilities`. */
  readonly registration?: (
    runtime: ExecutorRuntimeService,
  ) => ExecutorRegistration<ExecutorRuntimeService>;
  /** How the executor fails a steer: refused, as when its running turn ended, or with an outcome it cannot know. */
  readonly steerFails?: "outcome_unknown" | "storage_conflict";
  /** The Node's ledger says a turn runs, but its executor no longer holds it live. */
  readonly unheld?: boolean;
};

const INTERRUPTS = { interrupt: true, queue: true, turnStart: true } as const;
const STEERS = { ...INTERRUPTS, steer: true } as const;
const NEITHER = { queue: true, turnStart: true } as const;

/** The executor's command table: a queued turn's new text carries none of these (D-327). */
const COMMANDS = {
  commands: [{ class: "mutating", name: "compact" }],
  from: "1.0.0",
  transport: "test",
} as const;

const startedAt = Date.parse("2026-11-28T10:00:00.000Z");

/**
 * One Node over real SQLite turn storage and a test executor that records
 * each wake, steer and interrupt it receives. A counter is the clock, so
 * every write has a known instant.
 */
const makeNode = Effect.fn("makeNode")(function* (world: World) {
  const raw = makeSessionTestDatabase();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      raw.close();
    }),
  );
  const sessionId = makeReadySession(raw);
  const steers: Steer[] = [];
  const interrupts: string[] = [];
  const woken: string[] = [];
  const delivered = new Set<string>();
  const clock = { ticks: 0 };
  const now = (): string => {
    clock.ticks += 1;
    return new Date(startedAt + clock.ticks * 1000).toISOString();
  };
  const attempt = <TValue>(operation: () => TValue) =>
    Effect.try({
      catch: (error) =>
        error instanceof NodeRuntimeError
          ? error
          : makeNodeRuntimeError("internal_error", String(error)),
      try: operation,
    });
  const running = () => readTurnQueue(raw, sessionId).activeTurn;
  /** A write another request lands after a promote read its turn and before the promote's own write. */
  const races: { beforePromoteWrite?: () => void } = {};
  const runtime: ExecutorRuntimeService = {
    activateSession: () => Effect.void,
    interruptRunningTurn: ({ runtimeTurnId }) =>
      Effect.sync(() => {
        interrupts.push(runtimeTurnId);
        return { acknowledged: true } as const;
      }),
    observeSessions: Effect.sync(() => {
      const active = running();
      return world.unheld === true || active?.state !== "running"
        ? []
        : [
            {
              runtimeThreadId: "thread_01",
              sessionId,
              startedAt,
              turn: {
                runtimeTurnId: `runtime_${active.id}`,
                startedAt,
                turnId: active.id,
              },
            },
          ];
    }),
    steerRunningTurn: (input) =>
      world.steerFails === undefined
        ? Effect.sync(() => {
            steers.push(input);
            const delivery = delivered.has(input.commandId)
              ? "duplicate"
              : "new";
            delivered.add(input.commandId);
            return { delivery } as const;
          })
        : Effect.fail(
            makeNodeRuntimeError(world.steerFails, "The steer did not land."),
          ),
    stopSession: () => Effect.succeed(true),
    wakeSession: (id) =>
      Effect.sync(() => {
        woken.push(id);
      }),
  };
  const registration = world.registration?.(runtime) ?? {
    ...testRegistration("test-delivery", runtime, world.capabilities),
    commands: COMMANDS,
  };
  const executors = yield* makeExecutorRegistry([registration]);
  const services: TurnRequestServices = {
    database: {
      acknowledgeTurnInterrupt: (commandId) =>
        attempt(() => acknowledgeTurnInterrupt(raw, commandId, now())),
      cancelTurn: (input) => attempt(() => cancelQueuedTurn(raw, input, now())),
      claimPreparedTurnInterrupt: (commandId) =>
        attempt(() => claimPreparedTurnInterrupt(raw, commandId, now())),
      commit: (command) => attempt(() => commitCommand(raw, command, now())),
      editTurn: (input) => attempt(() => editQueuedTurn(raw, input, now())),
      fenceTurnInterruptUnknown: (commandId) =>
        attempt(() => fenceTurnInterruptUnknown(raw, commandId, now())),
      findCommand: (input) => attempt(() => findPersistedCommand(raw, input)),
      prepareTurnInterrupt: (input) =>
        attempt(() => prepareTurnInterrupt(raw, input, now())),
      previewProofs: makePreviewProofs(),
      promoteTurn: (input) =>
        attempt(() => {
          races.beforePromoteWrite?.();
          return promoteQueuedTurn(raw, input, now());
        }),
      readSessionIdentity: () =>
        Effect.succeed({ profile: "codex", runtime: "codex" } as const),
      readTurnInterrupt: (commandId) =>
        attempt(() => readTurnInterrupt(raw, commandId)),
      readTurnQueue: (id) => attempt(() => readTurnQueue(raw, id)),
      requirePersonWhilePaused: (input) =>
        attempt(() => {
          requirePersonWhilePaused(raw, input);
        }),
      sendTurn: (input) => attempt(() => sendTurn(raw, input, now())),
      settleTurnInterrupt: (commandId) =>
        attempt(() => settleTurnInterrupt(raw, commandId, now())),
      showSession: (id) =>
        attempt(() => {
          const shown = showSession(raw, id);
          return {
            ...shown,
            session: {
              ...shown.session,
              executor: {
                connectionId: "connection_01",
                kind: registration.id,
              },
            },
          };
        }),
      showTurn: (turnId) => attempt(() => showTurn(raw, turnId)),
    },
    executors,
  };
  const revision = () => showSession(raw, sessionId).session.revision;
  let commands = 0;
  const send = (
    text: string,
    options: {
      readonly commandId?: string;
      readonly delivery?: "now" | "queue";
      readonly expectedRevision?: string;
    } = {},
  ) => {
    commands += 1;
    return executeTurnRequest(services, {
      method: "turn.send",
      parameters: {
        commandId: options.commandId ?? `command_send_${String(commands)}`,
        ...(options.delivery === undefined
          ? {}
          : { delivery: options.delivery }),
        expectedRevision: options.expectedRevision ?? revision(),
        input: { text, type: "text" },
        sessionId,
      },
    }).pipe(
      Effect.flatMap((result) =>
        result.method === "turn.send"
          ? Effect.succeed(result)
          : Effect.die("A send result was expected."),
      ),
    );
  };
  const promote = (turnId: string, commandId: string, expected?: string) =>
    executeTurnRequest(services, {
      method: "turn.queue.promote",
      parameters: {
        commandId,
        expectedRevision: expected ?? showTurn(raw, turnId).turn.revision,
        turnId,
      },
    }).pipe(
      Effect.flatMap((result) =>
        result.method === "turn.queue.promote"
          ? Effect.succeed(result)
          : Effect.die("A promote result was expected."),
      ),
    );
  const edit = (turnId: string, commandId: string, text: string) =>
    executeTurnRequest(services, {
      method: "turn.queue.edit",
      parameters: {
        commandId,
        expectedRevision: showTurn(raw, turnId).turn.revision,
        input: { text, type: "text" },
        turnId,
      },
    }).pipe(
      Effect.flatMap((result) =>
        result.method === "turn.queue.edit"
          ? Effect.succeed(result)
          : Effect.die("An edit result was expected."),
      ),
    );
  /** Starts the next queued turn, as the Session's dispatcher does. */
  const runNext = (): string => {
    const claimed = claimNextQueuedTurn(raw, sessionId, now());
    if (claimed === undefined) throw new Error("No turn is queued.");
    markTurnRunning(
      raw,
      { runtimeTurnId: `runtime_${claimed.id}`, turnId: claimed.id },
      now(),
    );
    return claimed.id;
  };
  /** Ends the running turn, as its executor does once an interrupt lands. */
  const endInterrupted = (turnId: string): void => {
    settleRuntimeTurnInterrupt(raw, turnId, now());
  };
  /** Cancels a queued turn straight in storage, as a concurrent `turn.cancel` does. */
  const cancelNow = (turnId: string): void => {
    const parameters = {
      commandId: `command_cancel_${turnId}`,
      expectedRevision: showTurn(raw, turnId).turn.revision,
      turnId,
    };
    cancelQueuedTurn(
      raw,
      {
        actorId: "actor_other",
        parameters,
        requestDigest: turnCancelRequestDigest(parameters),
      },
      now(),
    );
  };
  return {
    cancelNow,
    edit,
    endInterrupted,
    interrupts,
    promote,
    queued: () => readTurnQueue(raw, sessionId).queue.map(({ id }) => id),
    races,
    raw,
    revision,
    runNext,
    running,
    send,
    services,
    sessionId,
    show: (turnId: string) => showTurn(raw, turnId).turn,
    steers,
    woken,
  };
});

describe("turn.send delivery (D-437)", () => {
  it.effect("keeps send order while every send queues", () =>
    Effect.gen(function* () {
      const node = yield* makeNode({ capabilities: INTERRUPTS });
      const first = yield* node.send("First");
      const second = yield* node.send("Second", { delivery: "queue" });
      const third = yield* node.send("Third");
      expect(node.queued()).toEqual([
        first.turn.id,
        second.turn.id,
        third.turn.id,
      ]);
      expect(node.runNext()).toBe(first.turn.id);
      expect(node.interrupts).toEqual([]);
      expect(node.steers).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "starts the turn at once on an idle Session in either mode, with no interrupt and no steer",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS });
        const queued = yield* node.send("Queued", { delivery: "queue" });
        expect(node.woken).toEqual([node.sessionId]);
        expect(node.runNext()).toBe(queued.turn.id);
        node.endInterrupted(queued.turn.id);
        const now = yield* node.send("Now", { delivery: "now" });
        expect(now).toMatchObject({
          delivery: "new",
          receipt: { method: "turn.send" },
          turn: { state: "queued" },
        });
        expect(now.path).toBeUndefined();
        expect(now.sourceTurnId).toBeUndefined();
        expect(node.woken).toEqual([node.sessionId, node.sessionId]);
        expect(node.runNext()).toBe(now.turn.id);
        expect(node.interrupts).toEqual([]);
        expect(node.steers).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "hands a now send to the running turn where the executor steers: one receipt, no new turn, no second delivery on a retry",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS });
        yield* node.send("Running");
        const waiting = yield* node.send("Waiting");
        const running = node.runNext();
        const expectedRevision = node.revision();
        const options = {
          commandId: "command_now_native",
          delivery: "now",
          expectedRevision,
        } as const;
        const sent = yield* node.send("Use the other API.", options);
        expect(sent).toMatchObject({
          delivery: "new",
          method: "turn.send",
          path: "native",
          receipt: { commandId: "command_now_native", method: "turn.send" },
          sourceTurnId: running,
          turn: { id: running, state: "running" },
        });
        expect(node.steers).toEqual([
          {
            commandId: "command_now_native",
            message: "Use the other API.",
            runtimeTurnId: `runtime_${running}`,
            sessionId: node.sessionId,
          },
        ]);
        expect(node.queued()).toEqual([waiting.turn.id]);
        expect(node.interrupts).toEqual([]);
        const replayed = yield* node.send("Use the other API.", options);
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          path: "native",
          sourceTurnId: running,
        });
        expect(replayed.receipt.receiptId).toBe(sent.receipt.receiptId);
        expect(node.steers).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses an agent's now send under a person's pause, the Session's own or a parent's, before the running turn takes it",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS });
        yield* node.send("Running");
        node.runNext();
        const parent = makeReadySession(node.raw, "_parent");
        const at = new Date(startedAt).toISOString();
        node.raw
          .prepare(
            `INSERT INTO session_spawns(child_session_id, parent_session_id,
               harness, command_id, created_at)
             VALUES (?, ?, 'pi', 'command_spawn_child', ?)`,
          )
          .run(node.sessionId, parent, at);
        const pause = (sessionId: string) =>
          node.raw
            .prepare(
              `INSERT INTO session_goals(session_id, revision, text, digest,
                 set_at, updated_at, state, paused_by)
               VALUES (?, 2, 'Ship it.', ?, ?, ?, 'paused', 'person_pause')`,
            )
            .run(sessionId, `sha256:${"a".repeat(64)}`, at, at);
        const nowAsAgent = (commandId: string) =>
          sendTurnRequest(
            node.services,
            {
              method: "turn.send",
              parameters: {
                commandId,
                delivery: "now",
                expectedRevision: node.revision(),
                input: { text: "Switch to the other API.", type: "text" },
                sessionId: node.sessionId,
              },
            },
            "actor_session_agent",
          ).pipe(
            Effect.flip,
            Effect.map(({ code }) => code),
          );
        pause(parent);
        const underParent = yield* nowAsAgent("command_now_parent");
        node.raw.prepare("DELETE FROM session_goals").run();
        pause(node.sessionId);
        const underOwn = yield* nowAsAgent("command_now_own");
        expect([underParent, underOwn]).toEqual([
          "session_paused",
          "session_paused",
        ]);
        expect(node.steers).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "puts a now send first and interrupts the running turn where the executor cannot steer, once across retries",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: INTERRUPTS });
        yield* node.send("Running");
        const waiting = yield* node.send("Waiting");
        const running = node.runNext();
        const options = {
          commandId: "command_now_interrupt",
          delivery: "now",
          expectedRevision: node.revision(),
        } as const;
        const sent = yield* node.send("Stop and do this.", options);
        expect(sent).toMatchObject({
          delivery: "new",
          path: "interrupt-restart",
          sourceTurnId: running,
          turn: { input: { text: "Stop and do this." }, state: "queued" },
        });
        expect(node.queued()).toEqual([sent.turn.id, waiting.turn.id]);
        expect(node.interrupts).toEqual([`runtime_${running}`]);
        expect(node.steers).toEqual([]);
        const replayed = yield* node.send("Stop and do this.", options);
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          path: "interrupt-restart",
          sourceTurnId: running,
          turn: { id: sent.turn.id },
        });
        expect(replayed.receipt.receiptId).toBe(sent.receipt.receiptId);
        expect(node.interrupts).toHaveLength(1);
        expect(node.queued()).toEqual([sent.turn.id, waiting.turn.id]);
        node.endInterrupted(running);
        expect(node.show(running).state).toBe("interrupted");
        expect(node.runNext()).toBe(sent.turn.id);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a now send on a running turn whose executor neither steers nor interrupts, and queues nothing",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: NEITHER });
        yield* node.send("Running");
        node.runNext();
        const refused = yield* Effect.flip(
          node.send("Too much to ask", { delivery: "now" }),
        );
        expect(refused).toMatchObject({ code: "command_not_implemented" });
        expect(node.queued()).toEqual([]);
        const queued = yield* node.send("Wait your turn", {
          delivery: "queue",
        });
        expect(node.queued()).toEqual([queued.turn.id]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a now send first in the queue when the running turn is no longer live in its executor",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS, unheld: true });
        yield* node.send("Running");
        const waiting = yield* node.send("Waiting");
        node.runNext();
        const sent = yield* node.send("Next up", { delivery: "now" });
        expect(sent.path).toBeUndefined();
        expect(node.queued()).toEqual([sent.turn.id, waiting.turn.id]);
        expect(node.steers).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a now send at a stale Session revision on either path and delivers nothing",
    () =>
      Effect.gen(function* () {
        const native = yield* makeNode({ capabilities: STEERS });
        yield* native.send("Running");
        native.runNext();
        const stale = yield* Effect.flip(
          native.send("Late", { delivery: "now", expectedRevision: "1" }),
        );
        expect(stale).toMatchObject({ code: "storage_conflict" });
        expect(native.steers).toEqual([]);
        const restart = yield* makeNode({ capabilities: INTERRUPTS });
        yield* restart.send("Running");
        restart.runNext();
        const refused = yield* Effect.flip(
          restart.send("Late", { delivery: "now", expectedRevision: "1" }),
        );
        expect(refused).toMatchObject({ code: "storage_conflict" });
        expect(restart.queued()).toEqual([]);
        expect(restart.interrupts).toEqual([]);
      }).pipe(Effect.scoped),
  );
});

describe("turn.queue.promote", () => {
  it.effect(
    "puts the promoted turn before the remaining queue during an active turn and interrupts it once across retries",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: INTERRUPTS });
        yield* node.send("Running");
        const second = yield* node.send("Second");
        const third = yield* node.send("Third");
        const fourth = yield* node.send("Fourth");
        const running = node.runNext();
        const revision = node.show(third.turn.id).revision;
        const promoted = yield* node.promote(
          third.turn.id,
          "command_promote_active",
          revision,
        );
        expect(promoted).toMatchObject({
          delivery: "new",
          method: "turn.queue.promote",
          outcome: "promoted",
          path: "interrupt-restart",
          receipt: { method: "turn.queue.promote" },
          sourceTurnId: running,
          turn: { id: third.turn.id, state: "queued" },
        });
        expect(node.queued()).toEqual([
          third.turn.id,
          second.turn.id,
          fourth.turn.id,
        ]);
        expect(node.interrupts).toEqual([`runtime_${running}`]);
        const replayed = yield* node.promote(
          third.turn.id,
          "command_promote_active",
          revision,
        );
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          outcome: "promoted",
          path: "interrupt-restart",
        });
        expect(replayed.receipt.receiptId).toBe(promoted.receipt.receiptId);
        expect(node.interrupts).toHaveLength(1);
        node.endInterrupted(running);
        expect(node.runNext()).toBe(third.turn.id);
        expect(node.queued()).toEqual([second.turn.id, fourth.turn.id]);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["Claude Code", claudeCodeRegistration],
    ["Codex", codexCliRegistration],
  ] as const)(
    "steers a promoted turn into a running %s turn: it leaves the queue completed and its text runs once, in the running turn",
    ([, registration]) =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS, registration });
        yield* node.send("Running");
        const second = yield* node.send("Second");
        const third = yield* node.send("Deliver me now");
        const running = node.runNext();
        const revision = node.show(third.turn.id).revision;
        const promoted = yield* node.promote(
          third.turn.id,
          "command_promote_steerable",
          revision,
        );
        expect(promoted).toMatchObject({
          delivery: "new",
          outcome: "promoted",
          path: "native",
          sourceTurnId: running,
          turn: { id: third.turn.id, responseText: "", state: "completed" },
        });
        expect(node.steers).toEqual([
          {
            commandId: "command_promote_steerable.now",
            message: "Deliver me now",
            runtimeTurnId: `runtime_${running}`,
            sessionId: node.sessionId,
          },
        ]);
        expect(node.interrupts).toEqual([]);
        expect(node.queued()).toEqual([second.turn.id]);
        const replayed = yield* node.promote(
          third.turn.id,
          "command_promote_steerable",
          revision,
        );
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          path: "native",
        });
        expect(replayed.receipt.receiptId).toBe(promoted.receipt.receiptId);
        expect(node.steers).toHaveLength(1);
        node.endInterrupted(running);
        expect(node.runNext()).toBe(second.turn.id);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "puts a promoted turn's text first in the queue when the running turn no longer takes it, so it still runs once",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({
          capabilities: STEERS,
          steerFails: "storage_conflict",
        });
        yield* node.send("Running");
        const second = yield* node.send("Second");
        const third = yield* node.send("Deliver me now");
        const running = node.runNext();
        const promoted = yield* node.promote(
          third.turn.id,
          "command_promote_refused",
          node.show(third.turn.id).revision,
        );
        expect(promoted).toMatchObject({
          outcome: "promoted",
          path: "native",
          turn: { id: third.turn.id, state: "completed" },
        });
        expect(node.steers).toEqual([]);
        expect(node.interrupts).toEqual([`runtime_${running}`]);
        const [handed, ...rest] = node.queued();
        expect(rest).toEqual([second.turn.id]);
        expect(node.show(handed ?? "")).toMatchObject({
          input: { text: "Deliver me now" },
          state: "queued",
        });
        node.endInterrupted(running);
        expect(node.runNext()).toBe(handed);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "never queues a promoted turn's text again when its steer may have landed",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({
          capabilities: STEERS,
          steerFails: "outcome_unknown",
        });
        yield* node.send("Running");
        const second = yield* node.send("Second");
        const third = yield* node.send("Deliver me at most once");
        const running = node.runNext();
        const failed = yield* Effect.flip(
          node.promote(
            third.turn.id,
            "command_promote_unknown",
            node.show(third.turn.id).revision,
          ),
        );
        expect(failed.code).toBe("outcome_unknown");
        expect(node.interrupts).toEqual([]);
        expect(node.queued()).toEqual([second.turn.id]);
        expect(node.show(third.turn.id).state).toBe("completed");
        expect(node.show(running).state).toBe("running");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers a promoted turn's text once when a dispatch lands between the promote's read and its write",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS });
        yield* node.send("Running");
        const queued = yield* node.send("Deliver me once");
        const running = node.runNext();
        const revision = node.show(queued.turn.id).revision;
        node.races.beforePromoteWrite = () => {
          node.endInterrupted(running);
          node.runNext();
        };
        const promoted = yield* node.promote(
          queued.turn.id,
          "command_promote_dispatch_race",
          revision,
        );
        expect(promoted).toMatchObject({
          outcome: "already_dispatched",
          turn: { id: queued.turn.id, state: "running" },
        });
        expect(node.steers).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers nothing when a cancel lands between the promote's read and its write",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS });
        yield* node.send("Running");
        const queued = yield* node.send("Cancel me");
        node.runNext();
        const revision = node.show(queued.turn.id).revision;
        node.races.beforePromoteWrite = () => {
          node.cancelNow(queued.turn.id);
        };
        const refused = yield* Effect.flip(
          node.promote(queued.turn.id, "command_promote_cancel_race", revision),
        );
        expect(refused).toMatchObject({ code: "turn_not_queued" });
        expect(node.show(queued.turn.id).state).toBe("failed");
        expect(node.steers).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "moves the turn first on an idle Session and wakes it, with no interrupt",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: INTERRUPTS });
        const first = yield* node.send("First");
        const second = yield* node.send("Second");
        const woken = node.woken.length;
        const promoted = yield* node.promote(
          second.turn.id,
          "command_promote_idle",
        );
        expect(promoted).toMatchObject({ outcome: "promoted" });
        expect(promoted.path).toBeUndefined();
        expect(node.queued()).toEqual([second.turn.id, first.turn.id]);
        expect(node.woken).toHaveLength(woken + 1);
        expect(node.interrupts).toEqual([]);
        expect(node.runNext()).toBe(second.turn.id);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers a turn that already left the queue as already dispatched, with the same receipt on a retry and nothing delivered",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: STEERS });
        const first = yield* node.send("First");
        const second = yield* node.send("Second");
        const running = node.runNext();
        expect(running).toBe(first.turn.id);
        const lost = yield* node.promote(
          first.turn.id,
          "command_promote_lost",
          "1",
        );
        expect(lost).toMatchObject({
          delivery: "new",
          outcome: "already_dispatched",
          turn: { id: first.turn.id, state: "running" },
        });
        expect(lost.path).toBeUndefined();
        const replayed = yield* node.promote(
          first.turn.id,
          "command_promote_lost",
          "1",
        );
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          outcome: "already_dispatched",
        });
        expect(replayed.receipt.receiptId).toBe(lost.receipt.receiptId);
        expect(node.steers).toEqual([]);
        expect(node.interrupts).toEqual([]);
        expect(node.queued()).toEqual([second.turn.id]);
      }).pipe(Effect.scoped),
  );
});

describe("turn.queue.edit", () => {
  it.effect(
    "replaces a queued turn's text in place and replays the same command with the same receipt",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: INTERRUPTS });
        const first = yield* node.send("First");
        const second = yield* node.send("Second");
        const edited = yield* node.edit(
          second.turn.id,
          "command_edit",
          "Second, reworded",
        );
        expect(edited).toMatchObject({
          delivery: "new",
          method: "turn.queue.edit",
          receipt: { method: "turn.queue.edit" },
          turn: {
            id: second.turn.id,
            input: { text: "Second, reworded" },
            revision: "2",
            state: "queued",
          },
        });
        expect(node.queued()).toEqual([first.turn.id, second.turn.id]);
        expect(node.steers).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a dispatched turn with turn_not_queued and a declared command with the command refusal, changing nothing",
    () =>
      Effect.gen(function* () {
        const node = yield* makeNode({ capabilities: INTERRUPTS });
        const first = yield* node.send("First");
        const second = yield* node.send("Second");
        node.runNext();
        const before = node.show(first.turn.id);
        const refused = yield* Effect.flip(
          node.edit(first.turn.id, "command_edit_running", "Too late"),
        );
        expect(refused).toMatchObject({
          code: "turn_not_queued",
          retryable: false,
        });
        expect(node.show(first.turn.id)).toEqual(before);
        const command = yield* Effect.flip(
          node.edit(second.turn.id, "command_edit_command", "/compact"),
        );
        expect(command).toMatchObject({ code: "session_command_refused" });
        expect(node.show(second.turn.id).input.text).toBe("Second");
        expect(node.show(second.turn.id).revision).toBe("1");
      }).pipe(Effect.scoped),
  );
});
