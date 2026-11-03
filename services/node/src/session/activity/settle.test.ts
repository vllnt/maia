import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Semaphore } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeApproval,
  makeApprovalService,
  openApproval,
  respondToApproval,
} from "../../approval/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import {
  inImmediateTransaction,
  noteTransactionCommand,
} from "../../storage/transaction/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import { insertSession } from "../../testing/port-lease-database.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  failSessionActivation,
  failSessionActivationRejectingTurns,
  listSessions,
  resumeSession,
  showSession,
  startSession,
  stopSession,
} from "../storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
} from "../storage/record/index.js";
import {
  cancelQueuedTurn,
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  interruptTurn,
  markTurnRunning,
  sendTurn,
  turnCancelRequestDigest,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  markSessionActivity,
  readSessionActivity,
  reconcileSessionActivity,
} from "./index.js";

const actorId = "actor_local_user";
const at = (second: number): string =>
  `2026-08-10T08:00:${String(second).padStart(2, "0")}.000Z`;
const EXPIRES = "2026-08-10T09:00:00.000Z";

type Announcement = {
  readonly approvalId?: string;
  readonly commandId?: string;
  readonly from: string;
  readonly to: string;
};

const announced = (
  database: DatabaseSync,
  sessionId: string,
): readonly Announcement[] =>
  database
    .prepare(
      `SELECT payload_json AS payloadJson, command_id AS commandId FROM domain_events
       WHERE aggregate_type = 'session-activity' AND aggregate_id = ?
       ORDER BY aggregate_sequence`,
    )
    .all(sessionId)
    .map((row) => {
      const payload = JSON.parse(String(row.payloadJson)) as {
        approvalId?: string;
        from: null | string;
        to: string;
      };
      return {
        ...(payload.approvalId === undefined
          ? {}
          : { approvalId: payload.approvalId }),
        ...(typeof row.commandId === "string"
          ? { commandId: row.commandId }
          : {}),
        from: String(payload.from),
        to: payload.to,
      };
    });

const trail = (database: DatabaseSync, sessionId: string): readonly string[] =>
  announced(database, sessionId).map(
    (event) =>
      `${event.from}>${event.to}${event.approvalId === undefined ? "" : `(${event.approvalId})`}`,
  );

const checkpoint = (database: DatabaseSync, sessionId: string): string => {
  const row = database
    .prepare(
      "SELECT activity, activity_approval_id AS approvalId FROM sessions WHERE session_id = ?",
    )
    .get(sessionId);
  return `${String(row?.activity)}:${String(row?.approvalId ?? "")}`;
};

describe("session activity settling", () => {
  let database: DatabaseSync;
  let sessionId: string;

  const live = (now = at(59)) => readSessionActivity(database, sessionId, now);
  const expectSettled = (): void => {
    const value = live();
    expect(checkpoint(database, sessionId)).toBe(
      `${String(value?.activity)}:${value?.approvalId ?? ""}`,
    );
  };

  const ask = (
    approvalId: string,
    now: string,
    { expiresAt = EXPIRES, kind = "command" } = {},
  ) =>
    openApproval(
      database,
      {
        approvalId,
        executor: "codex-cli",
        forSessionOffered: false,
        kind,
        sessionId,
        summary: "run it",
        turnId: "turn_x",
        workspaceId: "workspace_01",
        ...(kind === "question"
          ? {
              options: [
                { label: "A", optionId: "option_1" },
                { label: "B", optionId: "option_2" },
              ],
            }
          : {}),
      } as never,
      { expiresAt, now },
    );

  const close = (
    approvalId: string,
    now: string,
    status: "cancelled" | "expired" = "cancelled",
  ): void => {
    closeApproval(database, { approvalId, now, reason: "test", status });
  };

  /** A session with a running turn, ready for approvals. */
  const running = (): string => {
    activate();
    const turnId = send("command_send", "3");
    claimNextQueuedTurn(database, sessionId, at(5));
    markTurnRunning(database, { runtimeTurnId: "runtime_1", turnId }, at(6));
    return turnId;
  };

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const createParameters = {
      commandId: "command_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    sessionId = createSession(
      database,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      sessionTestRecordedAt,
    ).session.id;
  });

  afterEach(() => {
    database.close();
  });

  const activate = (): void => {
    const parameters = {
      commandId: "command_start",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(parameters),
      },
      at(1),
    );
    claimQueuedSessionActivation(database, sessionId, at(2));
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session",
        runtimeThreadId: "runtime_thread",
        sessionId,
      },
      at(3),
    );
  };

  const send = (commandId: string, expectedRevision: string): string => {
    const parameters = {
      commandId,
      expectedRevision,
      input: { text: "Prompt", type: "text" },
      sessionId,
    } as const;
    return sendTurn(
      database,
      { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
      at(4),
    ).turn.id;
  };

  it("announces creation as the first activity", () => {
    expect(trail(database, sessionId)).toEqual(["null>idle"]);
    expectSettled();
  });

  it("follows activation, turns and approvals with one event per change", () => {
    activate();
    expect(trail(database, sessionId)).toEqual([
      "null>idle",
      "idle>stopped",
      "stopped>idle",
    ]);
    const turnId = send("command_send", "3");
    claimNextQueuedTurn(database, sessionId, at(5));
    markTurnRunning(database, { runtimeTurnId: "runtime_1", turnId }, at(6));
    expect(trail(database, sessionId).slice(3)).toEqual(["idle>working"]);
    ask("approval_a1", at(7));
    ask("approval_a2", at(8));
    expect(trail(database, sessionId).slice(4)).toEqual([
      "working>waiting_approval(approval_a1)",
    ]);
    close("approval_a1", at(9));
    expect(trail(database, sessionId).slice(5)).toEqual([
      "waiting_approval>waiting_approval(approval_a2)",
    ]);
    close("approval_a2", at(10));
    completeTurn(database, { responseText: "done", turnId }, at(11));
    expect(trail(database, sessionId).slice(6)).toEqual([
      "waiting_approval>working",
      "working>idle",
    ]);
    expectSettled();
  });

  it("reads the activity and the newest turn on show and list", () => {
    const observed = () => {
      const { session } = showSession(database, sessionId);
      const listed = listSessions(database, {}).items.find(
        (item) => item.id === sessionId,
      );
      expect(listed).toEqual(session);
      return [session.activity, session.latestTurnState];
    };
    expect(observed()).toEqual(["idle", undefined]);
    activate();
    const turnId = send("command_send", "3");
    expect(observed()).toEqual(["working", undefined]);
    claimNextQueuedTurn(database, sessionId, at(5));
    markTurnRunning(database, { runtimeTurnId: "runtime_1", turnId }, at(6));
    expect(observed()).toEqual(["working", "running"]);
    completeTurn(database, { responseText: "done", turnId }, at(7));
    expect(observed()).toEqual(["idle", "completed"]);
    expect(showSession(database, sessionId).session.latestTurnId).toBe(turnId);
    const withdrawn = send("command_send_withdrawn", "7");
    const parameters = {
      commandId: "command_cancel_withdrawn",
      expectedRevision: "1",
      turnId: withdrawn,
    } as const;
    cancelQueuedTurn(
      database,
      {
        actorId,
        parameters,
        requestDigest: turnCancelRequestDigest(parameters),
      },
      at(9),
    );
    expect(observed()).toEqual(["idle", "completed"]);
  });

  it("ignores a question approval and fails a turn back to idle", () => {
    activate();
    const turnId = send("command_send", "3");
    claimNextQueuedTurn(database, sessionId, at(5));
    markTurnRunning(database, { runtimeTurnId: "runtime_1", turnId }, at(6));
    ask("approval_q", at(7), { kind: "question" });
    expect(live()?.activity).toBe("working");
    failTurn(
      database,
      { reason: "runtime_failed", state: "failed", turnId },
      at(8),
    );
    expect(trail(database, sessionId).slice(-1)).toEqual(["working>idle"]);
    expectSettled();
  });

  const touch = (now: string): void => {
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(sessionId);
    markSessionActivity(database, sessionId, now);
  };

  it("settles a Session once for a command that writes it and its turns", () => {
    running();
    send("command_send_b", "6");
    const before = announced(database, sessionId).length;
    failSessionActivationRejectingTurns(
      database,
      { reason: "runtime_exited", sessionId },
      at(9),
    );
    expect(announced(database, sessionId).length).toBe(before + 1);
    expect(trail(database, sessionId).slice(-1)).toEqual(["working>stopped"]);
    expect(announced(database, sessionId).at(-1)?.commandId).toBe(
      "command_start",
    );
    expectSettled();
  });

  it("leaves nothing behind when the transaction rolls back", () => {
    activate();
    const before = trail(database, sessionId);
    const row = checkpoint(database, sessionId);
    expect(() =>
      inImmediateTransaction(database, () => {
        touch(at(5));
        throw new Error("abort");
      }),
    ).toThrow("abort");
    expect(trail(database, sessionId)).toEqual(before);
    expect(checkpoint(database, sessionId)).toEqual(row);
  });

  it("announces a replayed command once", () => {
    activate();
    send("command_send", "3");
    send("command_send", "3");
    expect(trail(database, sessionId).slice(3)).toEqual(["idle>working"]);
  });

  const lifecycle = (
    method: "session.resume" | "session.stop",
    commandId: string,
  ) => {
    const parameters = {
      commandId,
      expectedRevision: showSession(database, sessionId).session.revision,
      sessionId,
    };
    return {
      actorId,
      parameters,
      requestDigest: sessionLifecycleRequestDigest(method, parameters),
    };
  };

  it("attributes stop with a pending turn to the stop command, then resume", () => {
    running();
    send("command_send_b", "6");
    stopSession(database, lifecycle("session.stop", "command_stop"), at(9));
    expect(trail(database, sessionId).slice(-1)).toEqual(["working>stopped"]);
    expect(announced(database, sessionId).at(-1)?.commandId).toBe(
      "command_stop",
    );
    resumeSession(
      database,
      lifecycle("session.resume", "command_resume"),
      at(10),
    );
    expect(showSession(database, sessionId).session.state).toBe("recovering");
    claimQueuedSessionActivation(database, sessionId, at(11));
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session",
        runtimeThreadId: "runtime_thread",
        sessionId,
      },
      at(12),
    );
    expect(trail(database, sessionId).slice(-1)).toEqual(["stopped>idle"]);
    expectSettled();
  });

  it("keeps waiting while another approval is pending after one expires", () => {
    running();
    ask("approval_a1", at(7), { expiresAt: at(20) });
    ask("approval_a2", at(8));
    expect(reconcileSessionActivity(database, at(30))).toBe(1);
    const last = announced(database, sessionId).at(-1);
    expect(last).toMatchObject({
      approvalId: "approval_a2",
      from: "waiting_approval",
      to: "waiting_approval",
    });
    expectSettled();
  });

  it("names the causing command, and reconcile names none", () => {
    activate();
    send("command_send", "3");
    expect(announced(database, sessionId).at(-1)?.commandId).toBe(
      "command_send",
    );
    ask("approval_a1", at(7), { expiresAt: at(30) });
    expect(reconcileSessionActivity(database, at(20))).toBe(0);
    expect(reconcileSessionActivity(database, at(40))).toBe(1);
    const last = announced(database, sessionId).at(-1);
    expect(last).toMatchObject({ from: "waiting_approval", to: "working" });
    expect(last?.commandId).toBeUndefined();
    expect(reconcileSessionActivity(database, at(41))).toBe(0);
  });

  it("clears a stale command when the next transaction begins", () => {
    activate();
    noteTransactionCommand(database, "command_start");
    inImmediateTransaction(database, () => {
      touch(at(5));
    });
    expect(trail(database, sessionId).slice(-1)).toEqual(["idle>stopped"]);
    expect(announced(database, sessionId).at(-1)?.commandId).toBeUndefined();
  });

  it("forgets a noted command and a mark when a transaction rolls back", () => {
    activate();
    const before = trail(database, sessionId);
    expect(() =>
      inImmediateTransaction(database, () => {
        noteTransactionCommand(database, "command_leaked");
        touch(at(5));
        throw new Error("abort");
      }),
    ).toThrow("abort");
    inImmediateTransaction(database, () => {
      database
        .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
        .run(sessionId);
    });
    expect(trail(database, sessionId)).toEqual(before);
    inImmediateTransaction(database, () => {
      markSessionActivity(database, sessionId, at(6));
    });
    expect(announced(database, sessionId).at(-1)?.commandId).toBeUndefined();
  });

  it("leaves no stray event after a failed approval close", () => {
    running();
    ask("approval_a1", at(7));
    const before = trail(database, sessionId);
    database.exec(
      `CREATE TEMP TRIGGER refuse_resolved BEFORE INSERT ON domain_events
       WHEN NEW.event_type = 'approval.resolved'
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    expect(() => {
      close("approval_a1", at(8));
    }).toThrow("refused");
    database.exec("DROP TRIGGER refuse_resolved");
    inImmediateTransaction(database, () => {
      database
        .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
        .run(sessionId);
    });
    expect(trail(database, sessionId)).toEqual(before);
    expect(checkpoint(database, sessionId)).toBe(
      "waiting_approval:approval_a1",
    );
  });

  it("follows a person's approval response", () => {
    running();
    const approval = ask("approval_a1", at(7));
    respondToApproval(database, {
      actorId,
      now: at(8),
      parameters: {
        approvalId: "approval_a1",
        commandId: "command_respond",
        decision: "approve",
        requestDigest: approval.requestDigest,
      } as never,
    });
    expect(trail(database, sessionId).slice(-2)).toEqual([
      "working>waiting_approval(approval_a1)",
      "waiting_approval>working",
    ]);
    expect(announced(database, sessionId).at(-1)?.commandId).toBe(
      "command_respond",
    );
    expectSettled();
  });

  it("stays working when a queued turn is cancelled behind a running one", () => {
    running();
    const queued = send("command_send_b", "6");
    const before = trail(database, sessionId);
    const parameters = {
      commandId: "command_cancel_b",
      expectedRevision: "1",
      turnId: queued,
    } as const;
    cancelQueuedTurn(
      database,
      {
        actorId,
        parameters,
        requestDigest: turnCancelRequestDigest(parameters),
      },
      at(9),
    );
    expect(trail(database, sessionId)).toEqual(before);
    expect(live()?.activity).toBe("working");
    expectSettled();
  });

  it("keeps the first pending approval when a later one resolves first", () => {
    running();
    ask("approval_a1", at(7));
    ask("approval_a2", at(8));
    const before = trail(database, sessionId);
    close("approval_a2", at(9));
    expect(trail(database, sessionId)).toEqual(before);
    close("approval_a1", at(10));
    expect(trail(database, sessionId).slice(-1)).toEqual([
      "waiting_approval>working",
    ]);
    expectSettled();
  });

  it("announces an expired approval only when the Node closes it", () => {
    running();
    ask("approval_a1", at(7), { expiresAt: at(30) });
    const before = trail(database, sessionId);
    expect(live(at(40))?.activity).toBe("working");
    expect(trail(database, sessionId)).toEqual(before);
    close("approval_a1", at(41), "expired");
    expect(trail(database, sessionId).slice(-1)).toEqual([
      "waiting_approval>working",
    ]);
    expectSettled();
  });

  it("recovers an approval that expired while the Node was down, after a failed close", () => {
    running();
    ask("approval_a1", at(7), { expiresAt: at(30) });
    database.exec(
      `CREATE TEMP TRIGGER refuse_resolved BEFORE INSERT ON domain_events
       WHEN NEW.event_type = 'approval.resolved'
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    expect(() => {
      close("approval_a1", at(41), "expired");
    }).toThrow("refused");
    database.exec("DROP TRIGGER refuse_resolved");
    expect(checkpoint(database, sessionId)).toBe(
      "waiting_approval:approval_a1",
    );
    expect(reconcileSessionActivity(database, at(42))).toBe(1);
    const last = announced(database, sessionId).at(-1);
    expect(last).toMatchObject({ from: "waiting_approval", to: "working" });
    expect(last?.commandId).toBeUndefined();
    expectSettled();
  });

  it("leaves activation failure stopped, and recovery stops then restarts it", () => {
    const parameters = {
      commandId: "command_start",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(parameters),
      },
      at(1),
    );
    claimQueuedSessionActivation(database, sessionId, at(2));
    failSessionActivation(
      database,
      { reason: "activation_failed", sessionId },
      at(3),
    );
    expect(trail(database, sessionId)).toEqual(["null>idle", "idle>stopped"]);
    expectSettled();
  });

  it.each([
    ["a turn deadline", "turn_deadline_exceeded", "outcome-unknown"],
    ["a runtime failure", "runtime_failed", "failed"],
  ] as const)("returns to idle after %s", (_name, reason, state) => {
    const turnId = running();
    failTurn(database, { reason, state, turnId }, at(9));
    expect(trail(database, sessionId).slice(-1)).toEqual(["working>idle"]);
    expectSettled();
  });

  it("returns to idle when the running turn is interrupted", () => {
    const turnId = running();
    interruptTurn(database, turnId, at(9));
    expect(trail(database, sessionId).slice(-1)).toEqual(["working>idle"]);
    expectSettled();
  });

  it("cancels the approvals a previous Node left open at start", async () => {
    running();
    ask("approval_a1", at(7));
    await Effect.runPromise(
      Effect.gen(function* () {
        const semaphore = yield* Semaphore.make(1);
        const service = makeApprovalService({ database, semaphore });
        return yield* service.cancelAbandoned;
      }),
    );
    expect(trail(database, sessionId).slice(-1)).toEqual([
      "waiting_approval>working",
    ]);
    expectSettled();
  });
});

const MUTATIONS = 2000;
const P95_CEILING_MILLISECONDS = 20;

const percentile95 = (samples: readonly number[]): number =>
  samples.toSorted((left, right) => left - right)[
    Math.ceil(0.95 * samples.length) - 1
  ] ?? Number.NaN;

/** One mutation per Session state flip; `settled` adds the mark, so the hook derives, appends and checkpoints. */
const flips = (database: DatabaseSync, settled: boolean): number[] =>
  Array.from({ length: MUTATIONS }, (_, index) => {
    const started = performance.now();
    inImmediateTransaction(database, () => {
      database
        .prepare("UPDATE sessions SET state = ? WHERE session_id = 'bench'")
        .run(index % 2 === 0 ? "stopped" : "idle");
      if (settled) markSessionActivity(database, "bench", at(0));
    });
    return performance.now() - started;
  });

describe("activity overhead", () => {
  it.runIf(process.env.MAIA_NODE_RUN_EVENT_BENCHMARK === "1")(
    "settles an activity-changing mutation within the append ceiling",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "maia-activity-bench-"));
      try {
        const database = new DatabaseSync(join(directory, "node.sqlite"));
        configureDatabase(database);
        applyMigrations(database, LATEST_SCHEMA_VERSION, at(0));
        insertSession(database, "bench");
        const plain = flips(database, false);
        const journalBytes = (): number =>
          Number(
            database
              .prepare("SELECT payload_bytes AS n FROM event_journal_meta")
              .get()?.n,
          );
        const bytesBefore = journalBytes();
        const settled = flips(database, true);
        const bytesPerMutation = (journalBytes() - bytesBefore) / MUTATIONS;
        const events = Number(
          database
            .prepare(
              "SELECT count(*) AS n FROM domain_events WHERE aggregate_type = 'session-activity'",
            )
            .get()?.n,
        );
        process.stdout.write(
          `${JSON.stringify({
            bytesPerMutation,
            events,
            mutations: MUTATIONS,
            plainP95Ms: percentile95(plain),
            settledP95Ms: percentile95(settled),
          })}\n`,
        );
        expect(events).toBe(MUTATIONS);
        expect(percentile95(settled)).toBeLessThanOrEqual(
          P95_CEILING_MILLISECONDS,
        );
        database.close();
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
    120_000,
  );
});
