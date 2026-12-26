import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../../storage/schema/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../../testing/database/index.js";
import { readSessionActivity } from "../../../activity/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  listSessionEvents,
  startSession,
} from "../../../storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../../storage/record/index.js";
import { sendTurn } from "../queue/index.js";
import { showTurn } from "../record/index.js";
import {
  turnInterruptRequestDigest,
  turnSendRequestDigest,
} from "../record/index.js";

import {
  acknowledgeTurnInterrupt,
  acknowledgeTurnInterruptEffect,
  claimPreparedTurnInterrupt,
  claimPreparedTurnInterruptEffect,
  countTurnInterruptCommands,
  fenceTurnInterruptUnknown,
  prepareTurnInterrupt,
  prepareTurnInterruptEffect,
  readTurnInterrupt,
  reconcileInFlightTurnInterrupts,
  settleRuntimeTurnInterrupt,
  settleRuntimeTurnInterruptEffect,
  settleTurnInterrupt,
  TURN_INTERRUPT_METHOD,
} from "./interrupt.js";
import {
  claimNextQueuedTurn,
  completeTurn,
  markTurnRunning,
} from "./lifecycle.js";

const actorId = "actor_local_user";

const makeReadySession = (database: DatabaseSync): string => {
  seedSessionTestPrimaryCheckout(database, {
    path: "/workspace/project",
    workspaceId: "workspace_01",
  });
  const createParameters = {
    commandId: "command_session_create_for_interrupt",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const sessionId = createSession(
    database,
    {
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    },
    sessionTestRecordedAt,
  ).session.id;
  const startParameters = {
    commandId: "command_session_start_for_interrupt",
    expectedRevision: "1",
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    },
    "2026-08-10T08:00:01.000Z",
  );
  claimQueuedSessionActivation(database, sessionId, "2026-08-10T08:00:02.000Z");
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_interrupt",
      runtimeThreadId: "runtime_thread_interrupt",
      sessionId,
    },
    "2026-08-10T08:00:03.000Z",
  );
  return sessionId;
};

const send = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
  },
) => {
  const parameters = {
    ...input,
    input: { text: `Prompt for ${input.commandId}`, type: "text" },
  } as const;
  return sendTurn(
    database,
    {
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    "2026-08-10T08:00:04.000Z",
  );
};

const interrupt = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly recordedAt?: string;
    readonly turnId: string;
  },
) => {
  const parameters = {
    commandId: input.commandId,
    expectedRevision: input.expectedRevision,
    turnId: input.turnId,
  };
  return prepareTurnInterrupt(
    database,
    {
      actorId,
      parameters,
      requestDigest: turnInterruptRequestDigest(parameters),
    },
    input.recordedAt ?? "2026-08-10T08:00:07.000Z",
  );
};

const readSessionRevision = (
  database: DatabaseSync,
  sessionId: string,
): string => {
  const row = database
    .prepare(
      "SELECT CAST(revision AS TEXT) AS revision FROM sessions WHERE session_id = ?",
    )
    .get(sessionId);
  if (row === undefined || typeof row !== "object" || !("revision" in row)) {
    throw new Error("The test session revision is missing.");
  }
  return String(row.revision);
};

const startRunningTurn = (
  database: DatabaseSync,
  sessionId: string,
  commandId: string,
) => {
  const queued = send(database, {
    commandId,
    expectedRevision: readSessionRevision(database, sessionId),
    sessionId,
  }).turn;
  claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
  markTurnRunning(
    database,
    { runtimeTurnId: `runtime_${commandId}`, turnId: queued.id },
    "2026-08-10T08:00:06.000Z",
  );
  return queued;
};

const sessionEventTypes = (database: DatabaseSync, sessionId: string) =>
  listSessionEvents(database, {
    afterSessionCursor: "0",
    limit: 32,
    sessionId,
  }).items.map((event) => event.eventType);

describe("durable turn interrupt commands", () => {
  let database: DatabaseSync;
  let sessionId: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    sessionId = makeReadySession(database);
  });

  afterEach(() => {
    database.close();
  });

  it("cancels a queued turn without requiring native emission", () => {
    const queued = send(database, {
      commandId: "command_turn_send_queued_interrupt",
      expectedRevision: "3",
      sessionId,
    }).turn;
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_queued",
      expectedRevision: "4",
      turnId: queued.id,
    });
    const duplicate = interrupt(database, {
      commandId: "command_turn_interrupt_queued",
      expectedRevision: "4",
      turnId: queued.id,
    });

    expect(created).toMatchObject({
      delivery: "new",
      method: TURN_INTERRUPT_METHOD,
      nativeRequired: false,
      phase: "settled",
      turn: { id: queued.id, state: "queued" },
    });
    expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
    expect(showTurn(database, queued.id).turn).toMatchObject({
      failureReason: "turn_rejected",
      state: "failed",
    });
    expect(
      readTurnInterrupt(database, created.receipt.commandId),
    ).toMatchObject({
      phase: "settled",
      turn: { state: "failed" },
    });
    expect(sessionEventTypes(database, sessionId)).toEqual(
      expect.arrayContaining(["turn.queued", "turn.failed"]),
    );
    expect(
      claimPreparedTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:08.000Z",
      ),
    ).toMatchObject({ kind: "not-dispatchable", reason: "already-settled" });
  });

  it("persists a running interrupt as prepared before any native claim", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_running_interrupt",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_running",
      expectedRevision: "6",
      turnId: turn.id,
    });

    expect(created).toMatchObject({
      delivery: "new",
      nativeRequired: true,
      phase: "prepared",
      runtimeTurnId: "runtime_command_turn_send_running_interrupt",
      turn: { state: "running" },
    });
    expect(showTurn(database, turn.id).turn.state).toBe("running");
    expect(sessionEventTypes(database, sessionId)).not.toContain(
      "turn.interrupted",
    );
    expect(
      database
        .prepare(
          "SELECT count(*) AS value FROM command_receipts WHERE method = ?",
        )
        .get(TURN_INTERRUPT_METHOD),
    ).toEqual({ value: 1 });
  });

  it("reports storage_corrupt when an interrupt command lost its phase row", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_missing_phase",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_missing_phase",
      expectedRevision: "6",
      turnId: turn.id,
    });
    database
      .prepare("DELETE FROM turn_interrupts WHERE command_id = ?")
      .run(created.receipt.commandId);

    expect(() =>
      readTurnInterrupt(database, created.receipt.commandId),
    ).toThrow(expect.objectContaining({ code: "storage_corrupt" }));
  });

  it("replays the original interrupt receipt after later phase changes", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_replay",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_replay",
      expectedRevision: "6",
      turnId: turn.id,
    });
    const claimed = claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    expect(claimed).toMatchObject({ kind: "claimed" });
    acknowledgeTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );
    settleTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:10.000Z",
    );

    expect(
      interrupt(database, {
        commandId: "command_turn_interrupt_replay",
        expectedRevision: "6",
        turnId: turn.id,
      }),
    ).toEqual({ ...created, delivery: "duplicate" });
    expect(
      readTurnInterrupt(database, created.receipt.commandId),
    ).toMatchObject({
      phase: "settled",
      turn: { state: "interrupted" },
    });
  });

  it("claims only a prepared running interrupt and never replays dispatch", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_claim",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_claim",
      expectedRevision: "6",
      turnId: turn.id,
    });
    const first = claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    const second = claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );

    expect(first).toEqual({
      commandId: created.receipt.commandId,
      kind: "claimed",
      runtimeTurnId: "runtime_command_turn_send_claim",
      sessionId,
      turnId: turn.id,
    });
    expect(second).toMatchObject({
      kind: "not-dispatchable",
      phase: "dispatching",
      reason: "not-prepared",
    });
    expect(readTurnInterrupt(database, created.receipt.commandId).phase).toBe(
      "dispatching",
    );
  });

  it("settles an acknowledged interrupt as exactly one terminal turn event", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_settle",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_settle",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    acknowledgeTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );
    const settled = settleTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:10.000Z",
    );

    expect(settled).toMatchObject({
      phase: "settled",
      turn: { state: "interrupted" },
    });
    expect(
      database
        .prepare("SELECT activity FROM sessions WHERE session_id = ?")
        .get(sessionId)?.activity,
    ).toBe(
      readSessionActivity(database, sessionId, "2026-08-10T08:00:10.000Z")
        ?.activity,
    );
    expect(
      settleTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:11.000Z",
      ),
    ).toMatchObject({ phase: "settled" });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "6",
        limit: 8,
        sessionId,
      }).items.filter((event) => event.eventType === "turn.interrupted"),
    ).toHaveLength(1);
  });

  it("fences dispatching and acknowledged crashes as outcome-unknown without replay", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_fence",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_fence",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    const fenced = fenceTurnInterruptUnknown(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );

    expect(fenced).toMatchObject({
      phase: "outcome-unknown",
      turn: { failureReason: "runtime_exited", state: "outcome-unknown" },
    });
    expect(
      claimPreparedTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:10.000Z",
      ),
    ).toMatchObject({ kind: "not-dispatchable", reason: "outcome-unknown" });
    expect(() =>
      acknowledgeTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:11.000Z",
      ),
    ).toThrow(NodeRuntimeError);
  });

  it("refuses to treat an acknowledged crash as interrupted success", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_ack_fence",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_ack_fence",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    acknowledgeTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );
    expect(
      fenceTurnInterruptUnknown(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:10.000Z",
      ),
    ).toMatchObject({
      phase: "outcome-unknown",
      turn: { state: "outcome-unknown" },
    });
    expect(showTurn(database, turn.id).turn.state).not.toBe("interrupted");
  });

  it("lets completion win a race and settles the interrupt without a second emit", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_complete_race",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_complete_race",
      expectedRevision: "6",
      turnId: turn.id,
    });
    completeTurn(
      database,
      { responseText: "already done", turnId: turn.id },
      "2026-08-10T08:00:08.000Z",
    );
    expect(
      claimPreparedTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:09.000Z",
      ),
    ).toMatchObject({ kind: "not-dispatchable", reason: "not-running" });
    expect(
      settleTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:10.000Z",
      ),
    ).toMatchObject({
      phase: "settled",
      turn: { state: "completed" },
    });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "6",
        limit: 8,
        sessionId,
      }).items.map((event) => event.eventType),
    ).toEqual(["turn.completed"]);
  });

  it("lets interrupt settlement win a race against later completion", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_interrupt_race",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_race",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    acknowledgeTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );
    settleTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:10.000Z",
    );

    expect(() =>
      completeTurn(
        database,
        { responseText: "too late", turnId: turn.id },
        "2026-08-10T08:00:11.000Z",
      ),
    ).toThrow(/required lifecycle state/u);
    expect(showTurn(database, turn.id).turn.state).toBe("interrupted");
  });

  it("rejects a second interrupt command and a terminal turn without a receipt", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_conflict",
    );
    interrupt(database, {
      commandId: "command_turn_interrupt_first",
      expectedRevision: "6",
      turnId: turn.id,
    });
    expect(() =>
      interrupt(database, {
        commandId: "command_turn_interrupt_second",
        expectedRevision: "6",
        turnId: turn.id,
      }),
    ).toThrow(/already has an interrupt command/u);
    claimPreparedTurnInterrupt(
      database,
      "command_turn_interrupt_first",
      "2026-08-10T08:00:08.000Z",
    );
    acknowledgeTurnInterrupt(
      database,
      "command_turn_interrupt_first",
      "2026-08-10T08:00:09.000Z",
    );
    settleTurnInterrupt(
      database,
      "command_turn_interrupt_first",
      "2026-08-10T08:00:10.000Z",
    );

    const other = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_terminal",
    );
    completeTurn(
      database,
      { responseText: "done", turnId: other.id },
      "2026-08-10T08:00:08.000Z",
    );
    expect(() =>
      interrupt(database, {
        commandId: "command_turn_interrupt_terminal",
        expectedRevision: readSessionRevision(database, sessionId),
        turnId: other.id,
      }),
    ).toThrow(/no longer legally interruptible/u);
    expect(countTurnInterruptCommands(database)).toBe(1);
  });

  it("fences a dispatching turn without emitting a native interrupt", () => {
    const queued = send(database, {
      commandId: "command_turn_send_dispatching",
      expectedRevision: "3",
      sessionId,
    }).turn;
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_dispatching",
      expectedRevision: "5",
      turnId: queued.id,
    });

    expect(created).toMatchObject({
      nativeRequired: false,
      phase: "outcome-unknown",
    });
    expect(showTurn(database, queued.id).turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(
      claimPreparedTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:08.000Z",
      ),
    ).toMatchObject({ kind: "not-dispatchable" });
  });

  it("rejects stale revisions, digest mismatches, and excess properties", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_invalid",
    );
    expect(() =>
      interrupt(database, {
        commandId: "command_turn_interrupt_stale",
        expectedRevision: "3",
        turnId: turn.id,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message: expect.stringContaining(
          "the session is now at revision 6 (an interrupt takes the session revision)",
        ),
      }),
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_digest",
      expectedRevision: "6",
      turnId: turn.id,
    });
    expect(() =>
      prepareTurnInterrupt(
        database,
        {
          actorId,
          parameters: {
            commandId: created.receipt.commandId,
            expectedRevision: "7",
            turnId: turn.id,
          },
          requestDigest: turnInterruptRequestDigest({
            commandId: created.receipt.commandId,
            expectedRevision: "7",
            turnId: turn.id,
          }),
        },
        "2026-08-10T08:00:08.000Z",
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(() =>
      prepareTurnInterrupt(
        database,
        {
          actorId,
          parameters: {
            commandId: "command_turn_interrupt_excess",
            expectedRevision: "6",
            extra: true,
            turnId: turn.id,
          } as never,
          requestDigest: turnInterruptRequestDigest({
            commandId: "command_turn_interrupt_excess",
            expectedRevision: "6",
            turnId: turn.id,
          }),
        },
        "2026-08-10T08:00:08.000Z",
      ),
    ).toThrow(/invalid/u);
  });

  it("rolls back the interrupt command when its durable event is rejected", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_rollback",
    );
    const before = {
      events: (
        database
          .prepare("SELECT count(*) AS value FROM domain_events")
          .get() as {
          value: number;
        }
      ).value,
      receipts: countTurnInterruptCommands(database),
      turn: showTurn(database, turn.id).turn.state,
    };
    database.exec(`CREATE TRIGGER reject_interrupt_event
      BEFORE INSERT ON domain_events
      WHEN NEW.event_type = 'turn.interrupt.prepared'
      BEGIN
        SELECT RAISE(ABORT, 'interrupt event rejected by test');
      END`);
    expect(() =>
      interrupt(database, {
        commandId: "command_turn_interrupt_rollback",
        expectedRevision: "6",
        turnId: turn.id,
      }),
    ).toThrow();
    expect({
      events: (
        database
          .prepare("SELECT count(*) AS value FROM domain_events")
          .get() as {
          value: number;
        }
      ).value,
      receipts: countTurnInterruptCommands(database),
      turn: showTurn(database, turn.id).turn.state,
    }).toEqual(before);
    database.exec("DROP TRIGGER reject_interrupt_event");
    expect(
      interrupt(database, {
        commandId: "command_turn_interrupt_rollback",
        expectedRevision: "6",
        turnId: turn.id,
      }),
    ).toMatchObject({ delivery: "new", phase: "prepared" });
  });

  it("reconciles leftover interrupt phases to outcome-unknown", () => {
    const prepared = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_reconcile_prepared",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_reconcile",
      expectedRevision: "6",
      turnId: prepared.id,
    });
    expect(
      reconcileInFlightTurnInterrupts(database, "2026-08-10T08:00:08.000Z"),
    ).toBe(1);
    expect(
      readTurnInterrupt(database, created.receipt.commandId),
    ).toMatchObject({
      phase: "outcome-unknown",
      turn: { state: "outcome-unknown" },
    });
    expect(
      reconcileInFlightTurnInterrupts(database, "2026-08-10T08:00:09.000Z"),
    ).toBe(0);
  });

  it("refuses to settle a dispatching interrupt as interrupted", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_dispatch_settle",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_dispatch_settle",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    expect(() =>
      settleTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:09.000Z",
      ),
    ).toThrow(/cannot settle as interrupted/u);
  });

  it("exposes named Effect.fn boundaries over the same SQLite operations", async () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_effect",
    );
    const parameters = {
      commandId: "command_turn_interrupt_effect",
      expectedRevision: "6",
      turnId: turn.id,
    };
    const created = await Effect.runPromise(
      prepareTurnInterruptEffect(
        database,
        {
          actorId,
          parameters,
          requestDigest: turnInterruptRequestDigest(parameters),
        },
        "2026-08-10T08:00:07.000Z",
      ),
    );
    const claimed = await Effect.runPromise(
      claimPreparedTurnInterruptEffect(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:08.000Z",
      ),
    );
    const acknowledged = await Effect.runPromise(
      acknowledgeTurnInterruptEffect(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:09.000Z",
      ),
    );
    expect(claimed).toMatchObject({ kind: "claimed" });
    expect(acknowledged.phase).toBe("acknowledged");
  });
});

const interruptedSessionEvents = (
  database: DatabaseSync,
  sessionId: string,
  afterSessionCursor: string,
) =>
  listSessionEvents(database, {
    afterSessionCursor,
    limit: 8,
    sessionId,
  }).items.filter((event) => event.eventType === "turn.interrupted");

describe("runtime turn interrupt settlement", () => {
  let database: DatabaseSync;
  let sessionId: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    sessionId = makeReadySession(database);
  });

  afterEach(() => {
    database.close();
  });

  it("uses the exact legacy interruptTurn path when no command exists", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_legacy",
    );

    const settled = settleRuntimeTurnInterrupt(
      database,
      turn.id,
      "2026-08-10T08:00:07.000Z",
    );

    expect(settled).toMatchObject({
      kind: "direct",
      turn: { id: turn.id, state: "interrupted" },
    });
    expect(showTurn(database, turn.id).turn.state).toBe("interrupted");
    expect(countTurnInterruptCommands(database)).toBe(0);
    expect(interruptedSessionEvents(database, sessionId, "6")).toHaveLength(1);
  });

  it("settles a dispatching interrupt before acknowledgement", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_dispatching",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_runtime_dispatching",
      expectedRevision: "6",
      turnId: turn.id,
    });
    expect(
      claimPreparedTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:08.000Z",
      ),
    ).toMatchObject({ kind: "claimed" });

    const settled = settleRuntimeTurnInterrupt(
      database,
      turn.id,
      "2026-08-10T08:00:09.000Z",
    );

    expect(settled).toMatchObject({
      command: {
        phase: "settled",
        turn: { id: turn.id, state: "interrupted" },
      },
      kind: "command",
    });
    expect(
      readTurnInterrupt(database, created.receipt.commandId),
    ).toMatchObject({
      phase: "settled",
      turn: { state: "interrupted" },
    });
    expect(
      acknowledgeTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:10.000Z",
      ),
    ).toMatchObject({
      phase: "settled",
      turn: { state: "interrupted" },
    });
    expect(interruptedSessionEvents(database, sessionId, "6")).toHaveLength(1);
  });

  it("settles an acknowledged interrupt from the runtime callback", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_ack",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_runtime_ack",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    acknowledgeTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );

    expect(
      settleRuntimeTurnInterrupt(database, turn.id, "2026-08-10T08:00:10.000Z"),
    ).toMatchObject({
      command: { phase: "settled", turn: { state: "interrupted" } },
      kind: "command",
    });
    expect(showTurn(database, turn.id).turn.state).toBe("interrupted");
    expect(interruptedSessionEvents(database, sessionId, "6")).toHaveLength(1);
  });

  it("is idempotent for a duplicate runtime callback and emits one event", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_duplicate",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_runtime_duplicate",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );

    const first = settleRuntimeTurnInterrupt(
      database,
      turn.id,
      "2026-08-10T08:00:09.000Z",
    );
    const second = settleRuntimeTurnInterrupt(
      database,
      turn.id,
      "2026-08-10T08:00:10.000Z",
    );

    expect(first).toMatchObject({
      command: { phase: "settled" },
      kind: "command",
    });
    expect(second).toEqual(first);
    expect(interruptedSessionEvents(database, sessionId, "6")).toHaveLength(1);
    expect(
      claimPreparedTurnInterrupt(
        database,
        created.receipt.commandId,
        "2026-08-10T08:00:11.000Z",
      ),
    ).toMatchObject({ kind: "not-dispatchable", reason: "already-settled" });
  });

  it("settles the command when completion already won without rewriting the turn", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_completed",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_runtime_completed",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    completeTurn(
      database,
      { responseText: "already done", turnId: turn.id },
      "2026-08-10T08:00:09.000Z",
    );

    expect(
      settleRuntimeTurnInterrupt(database, turn.id, "2026-08-10T08:00:10.000Z"),
    ).toMatchObject({
      command: { phase: "settled", turn: { state: "completed" } },
      kind: "command",
    });
    expect(showTurn(database, turn.id).turn.state).toBe("completed");
    expect(interruptedSessionEvents(database, sessionId, "6")).toHaveLength(0);
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "6",
        limit: 8,
        sessionId,
      }).items.map((event) => event.eventType),
    ).toEqual(["turn.completed"]);
  });

  it("never upgrades an outcome-unknown interrupt to settled success", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_unknown",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_runtime_unknown",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    fenceTurnInterruptUnknown(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:09.000Z",
    );

    expect(
      settleRuntimeTurnInterrupt(database, turn.id, "2026-08-10T08:00:10.000Z"),
    ).toMatchObject({
      command: {
        phase: "outcome-unknown",
        turn: { failureReason: "runtime_exited", state: "outcome-unknown" },
      },
      kind: "command",
    });
    expect(showTurn(database, turn.id).turn.state).toBe("outcome-unknown");
    expect(interruptedSessionEvents(database, sessionId, "6")).toHaveLength(0);
  });

  it("fails closed for a prepared interrupt and leaves the turn running", () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_prepared",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_runtime_prepared",
      expectedRevision: "6",
      turnId: turn.id,
    });

    expect(() =>
      settleRuntimeTurnInterrupt(database, turn.id, "2026-08-10T08:00:08.000Z"),
    ).toThrow(/cannot settle from the runtime callback/u);
    expect(
      readTurnInterrupt(database, created.receipt.commandId),
    ).toMatchObject({
      phase: "prepared",
      turn: { state: "running" },
    });
    expect(interruptedSessionEvents(database, sessionId, "6")).toHaveLength(0);
  });

  it("exposes a named Effect.fn boundary over the same SQLite settlement", async () => {
    const turn = startRunningTurn(
      database,
      sessionId,
      "command_turn_send_runtime_effect",
    );
    const created = interrupt(database, {
      commandId: "command_turn_interrupt_runtime_effect",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      database,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );

    await expect(
      Effect.runPromise(
        settleRuntimeTurnInterruptEffect(
          database,
          turn.id,
          "2026-08-10T08:00:09.000Z",
        ),
      ),
    ).resolves.toMatchObject({
      command: { phase: "settled" },
      kind: "command",
    });
  });
});

describe("durable turn interrupt restart", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
    );
  });

  it("returns the original receipt after a real SQLite reopen and never replays dispatch", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-turn-interrupt-"));
    roots.push(root);
    const path = join(root, "maia.sqlite");
    const first = new DatabaseSync(path);
    configureDatabase(first);
    applyMigrations(first, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
    seedSessionTestWorkspace(first, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    const sessionId = makeReadySession(first);
    const turn = startRunningTurn(
      first,
      sessionId,
      "command_turn_send_restart",
    );
    const created = interrupt(first, {
      commandId: "command_turn_interrupt_restart",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      first,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    first.close();

    const reopened = new DatabaseSync(path);
    configureDatabase(reopened);
    try {
      const duplicate = interrupt(reopened, {
        commandId: "command_turn_interrupt_restart",
        expectedRevision: "6",
        turnId: turn.id,
      });
      expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
      expect(
        claimPreparedTurnInterrupt(
          reopened,
          created.receipt.commandId,
          "2026-08-10T08:00:09.000Z",
        ),
      ).toMatchObject({
        kind: "not-dispatchable",
        phase: "dispatching",
      });
      expect(
        reconcileInFlightTurnInterrupts(reopened, "2026-08-10T08:00:10.000Z"),
      ).toBe(1);
      expect(readTurnInterrupt(reopened, created.receipt.commandId).phase).toBe(
        "outcome-unknown",
      );
    } finally {
      reopened.close();
    }
  });

  it("returns the settled runtime interrupt after a real SQLite reopen", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-turn-interrupt-runtime-"));
    roots.push(root);
    const path = join(root, "maia.sqlite");
    const first = new DatabaseSync(path);
    configureDatabase(first);
    applyMigrations(first, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
    seedSessionTestWorkspace(first, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    const sessionId = makeReadySession(first);
    const turn = startRunningTurn(
      first,
      sessionId,
      "command_turn_send_runtime_restart",
    );
    const created = interrupt(first, {
      commandId: "command_turn_interrupt_runtime_restart",
      expectedRevision: "6",
      turnId: turn.id,
    });
    claimPreparedTurnInterrupt(
      first,
      created.receipt.commandId,
      "2026-08-10T08:00:08.000Z",
    );
    const settled = settleRuntimeTurnInterrupt(
      first,
      turn.id,
      "2026-08-10T08:00:09.000Z",
    );
    expect(settled).toMatchObject({
      command: { phase: "settled", turn: { state: "interrupted" } },
      kind: "command",
    });
    first.close();

    const reopened = new DatabaseSync(path);
    configureDatabase(reopened);
    try {
      expect(
        readTurnInterrupt(reopened, created.receipt.commandId),
      ).toMatchObject({
        phase: "settled",
        turn: { state: "interrupted" },
      });
      expect(showTurn(reopened, turn.id).turn.state).toBe("interrupted");
      expect(
        settleRuntimeTurnInterrupt(
          reopened,
          turn.id,
          "2026-08-10T08:00:10.000Z",
        ),
      ).toMatchObject({
        command: { phase: "settled", turn: { state: "interrupted" } },
        kind: "command",
      });
      expect(
        listSessionEvents(reopened, {
          afterSessionCursor: "6",
          limit: 8,
          sessionId,
        }).items.filter((event) => event.eventType === "turn.interrupted"),
      ).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });
});
