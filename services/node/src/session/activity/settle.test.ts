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
import { keepBackgroundMarks, markBackgroundJob } from "../background/index.js";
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
  setTurnSignal,
  turnCancelRequestDigest,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  markSessionActivity,
  readSessionActivity,
  readSessionStatus,
  reconcileSessionActivity,
  type TurnSignalChange,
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

const statusTrail = (
  database: DatabaseSync,
  sessionId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT payload_json AS payloadJson FROM domain_events
       WHERE aggregate_type = 'session-status' AND aggregate_id = ?
       ORDER BY aggregate_sequence`,
    )
    .all(sessionId)
    .map((row) => {
      const payload = JSON.parse(String(row.payloadJson)) as {
        approvalId?: string;
        from: null | string;
        to: string;
      };
      return `${String(payload.from)}>${payload.to}${payload.approvalId === undefined ? "" : `(${payload.approvalId})`}`;
    });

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

  const trailFrom = (skip: number) =>
    statusTrail(database, sessionId).slice(skip);
  const liveStatus = () => readSessionStatus(database, sessionId, at(59));
  const ask = (
    approvalId: string,
    now: string,
    { expiresAt = EXPIRES, kind = "command", summary = "run it" } = {},
  ) =>
    openApproval(
      database,
      {
        approvalId,
        executor: "codex-cli",
        forSessionOffered: false,
        kind,
        sessionId,
        summary,
        turnId: "turn_x",
        workspaceId: "workspace_01",
        ...(kind === "question"
          ? {
              options: [
                { label: `${summary} A`, optionId: "option_1" },
                { label: `${summary} B`, optionId: "option_2" },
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

  const revision = (): string =>
    showSession(database, sessionId).session.revision;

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
      method: "approval.respond",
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
        return yield* service.reconcileAtStart(new Set());
      }),
    );
    expect(trail(database, sessionId).slice(-1)).toEqual([
      "waiting_approval>working",
    ]);
    expectSettled();
  });
  const inboxItems = () =>
    database
      .prepare(
        "SELECT kind, session_id AS sessionId, turn_id AS turnId, state FROM inbox_items ORDER BY created_at, kind",
      )
      .all();

  describe("status", () => {
    it("announces one event per change and names the prompt it waits on", () => {
      expect(statusTrail(database, sessionId)).toEqual(["null>idle"]);
      const turnId = running();
      expect(trailFrom(1)).toEqual([
        "idle>starting",
        "starting>idle",
        "idle>working",
      ]);
      ask("approval_q1", at(7), { kind: "question" });
      ask("approval_q2", at(8), { kind: "question" });
      ask("approval_c1", at(9));
      expect(trailFrom(4)).toEqual(["working>question(approval_q1)"]);
      close("approval_q1", at(10));
      close("approval_q2", at(11));
      expect(trailFrom(5)).toEqual([
        "question>question(approval_q2)",
        "question>approval(approval_c1)",
      ]);
      close("approval_c1", at(12));
      completeTurn(database, { responseText: "done", turnId }, at(13));
      expect(trailFrom(7)).toEqual(["approval>working", "working>done"]);
      expect(liveStatus()).toEqual({ status: "done" });
      expect(
        database
          .prepare("SELECT status FROM sessions WHERE session_id = ?")
          .get(sessionId)?.status,
      ).toBe("done");
    });

    it("stays working, not done, while a background job the Session marked still runs", () => {
      const turnId = running();
      markBackgroundJob(
        { actorId: `actor_${sessionId}`, database, now: at(7) },
        { commandId: "command_mark", jobId: "job_01", sessionId },
        true,
      );
      completeTurn(database, { responseText: "started it", turnId }, at(8));
      expect(liveStatus()).toEqual({ status: "working" });
      expect(trailFrom(4)).toEqual([]);
      expect(
        inboxItems().filter(({ kind }) => kind === "finished_session"),
      ).toEqual([]);
      keepBackgroundMarks({ database, now: at(9) }, sessionId, ["job_01"]);
      expect(liveStatus()).toEqual({ status: "working" });
      keepBackgroundMarks({ database, now: at(10) }, sessionId, []);
      expect(trailFrom(4)).toEqual(["working>done"]);
      expect(
        inboxItems().filter(({ kind }) => kind === "finished_session"),
      ).toHaveLength(1);
    });

    it("keeps a failed turn an error until accepted work supersedes it", () => {
      const turnId = running();
      failTurn(
        database,
        { reason: "runtime_failed", state: "failed", turnId },
        at(7),
      );
      expect(liveStatus()?.status).toBe("error");
      const next = send("command_send_2", "7");
      expect(liveStatus()?.status).toBe("working");
      claimNextQueuedTurn(database, sessionId, at(8));
      markTurnRunning(
        database,
        { runtimeTurnId: "runtime_2", turnId: next },
        at(9),
      );
      completeTurn(database, { responseText: "ok", turnId: next }, at(10));
      expect(trailFrom(4)).toEqual([
        "working>error",
        "error>working",
        "working>done",
      ]);
    });

    it("reads a refused start after a success as an error, and a withdrawn turn as nothing", () => {
      const turnId = running();
      completeTurn(database, { responseText: "ok", turnId }, at(7));
      expect(liveStatus()?.status).toBe("done");
      const refused = send("command_send_2", revision());
      claimNextQueuedTurn(database, sessionId, at(8));
      failTurn(
        database,
        { reason: "runtime_failed", state: "failed", turnId: refused },
        at(9),
      );
      expect(liveStatus()?.status).toBe("error");
      const withdrawn = send("command_send_3", revision());
      failTurn(
        database,
        { reason: "turn_rejected", state: "failed", turnId: withdrawn },
        at(10),
      );
      expect(liveStatus()?.status).toBe("error");
    });

    it("reads a refused first start as an error", () => {
      activate();
      const refused = send("command_send", "3");
      claimNextQueuedTurn(database, sessionId, at(5));
      failTurn(
        database,
        { reason: "runtime_failed", state: "failed", turnId: refused },
        at(6),
      );
      expect(liveStatus()?.status).toBe("error");
      expect(trailFrom(-1)).toEqual(["working>error"]);
    });

    it("keeps a withdrawn first turn idle", () => {
      activate();
      const withdrawn = send("command_send", "3");
      failTurn(
        database,
        { reason: "turn_rejected", state: "failed", turnId: withdrawn },
        at(5),
      );
      expect(liveStatus()?.status).toBe("idle");
    });

    it("posts the person's inbox item when a Session finishes or a turn fails", () => {
      const turnId = running();
      completeTurn(database, { responseText: "ok", turnId }, at(7));
      expect(inboxItems()).toEqual([
        { kind: "finished_session", sessionId, state: "open", turnId },
      ]);
      const refused = send("command_send_2", revision());
      claimNextQueuedTurn(database, sessionId, at(8));
      failTurn(
        database,
        { reason: "runtime_failed", state: "failed", turnId: refused },
        at(9),
      );
      expect(inboxItems()).toEqual([
        { kind: "finished_session", sessionId, state: "open", turnId },
        {
          kind: "failed_turn",
          sessionId,
          state: "open",
          turnId: refused,
        },
      ]);
    });

    it("leaves a child's outcome to the Session that made it", () => {
      insertSession(database, "session_parent");
      database
        .prepare(
          "INSERT OR REPLACE INTO session_lineage(session_id, role, parent_session_id, depth) VALUES (?, 'worker', 'session_parent', 2)",
        )
        .run(sessionId);
      const turnId = running();
      completeTurn(database, { responseText: "ok", turnId }, at(7));
      expect(liveStatus()?.status).toBe("done");
      expect(inboxItems()).toEqual([]);
    });

    it("names the approval in the event and keeps every word of the prompt out of the journal", () => {
      const canary = "CANARY-7f3a-secret";
      running();
      ask("approval_q", at(7), { kind: "question", summary: canary });
      close("approval_q", at(8));
      ask("approval_c", at(9), { summary: canary });
      const rows = database
        .prepare("SELECT payload_json AS payloadJson FROM domain_events")
        .all()
        .map((row) => String(row.payloadJson));
      expect(rows.some((row) => row.includes(canary))).toBe(false);
      expect(rows).toContain(
        JSON.stringify({
          approvalId: "approval_q",
          from: "working",
          to: "question",
        }),
      );
      expect(trailFrom(-3)).toEqual([
        "working>question(approval_q)",
        "question>working",
        "working>approval(approval_c)",
      ]);
    });

    it("reads a status it cannot decode as unknown, never throws, and re-announces it from unknown", () => {
      running();
      database.exec("UPDATE sessions SET status = 'paused'");
      expect(showSession(database, sessionId).session.status).toBe("unknown");
      expect(
        listSessions(database, {}).items.find((item) => item.id === sessionId)
          ?.status,
      ).toBe("unknown");
      expect(reconcileSessionActivity(database, at(30))).toBe(1);
      expect(trailFrom(-1)).toEqual(["unknown>working"]);
    });

    it("reads a waiting Session whose approval record is unreadable as unknown with no prompt", () => {
      running();
      ask("approval_q", at(7), { kind: "question" });
      database.exec(
        "UPDATE session_approvals SET record_json = '{\"damaged\": true}'",
      );
      expect(liveStatus()).toEqual({ status: "unknown" });
      const { session } = showSession(database, sessionId);
      expect(session.prompt).toBeUndefined();
      expect(session.status).toBe("unknown");
    });

    it("announces nothing and keeps reconciling when an undecodable status meets an unreadable approval", () => {
      running();
      ask("approval_q", at(7), { kind: "question" });
      database.exec(
        "UPDATE sessions SET status = 'paused', status_approval_id = 'approval_q'",
      );
      database.exec(
        "UPDATE session_approvals SET record_json = '{\"damaged\": true}'",
      );
      const before = trailFrom(0);
      expect(liveStatus()).toEqual({ status: "unknown" });
      expect(reconcileSessionActivity(database, at(30))).toBe(0);
      expect(trailFrom(0)).toEqual(before);
    });

    it("reads the status and the prompt on show and list, and the prompt only while waiting", () => {
      running();
      ask("approval_q", at(7), { kind: "question" });
      const { session } = showSession(database, sessionId);
      expect(session.status).toBe("question");
      expect(session.prompt).toEqual({
        approvalId: "approval_q",
        expiresAt: EXPIRES,
        kind: "question",
        options: [
          { label: "run it A", optionId: "option_1" },
          { label: "run it B", optionId: "option_2" },
        ],
        summary: "run it",
      });
      const listed = listSessions(database, {}).items.find(
        (item) => item.id === sessionId,
      );
      expect(listed).toEqual({
        ...session,
        prompt: {
          approvalId: "approval_q",
          expiresAt: EXPIRES,
          kind: "question",
        },
      });
      expect(JSON.stringify(listed)).not.toContain("run it");
      close("approval_q", at(8));
      const after = showSession(database, sessionId).session;
      expect(after.status).toBe("working");
      expect(after.prompt).toBeUndefined();
    });

    it("announces a harness signal, clears it by cause, and lets a prompt outrank it", () => {
      const turnId = running();
      const skip = statusTrail(database, sessionId).length;
      const signal = (change: TurnSignalChange, second: number) =>
        setTurnSignal(database, { ...change, turnId }, at(second));
      expect(signal({ set: "compacting" }, 7)).toBe(true);
      expect(signal({ set: "compacting" }, 8)).toBe(false);
      expect(liveStatus()?.status).toBe("compacting");
      expect(signal({ clear: "rate_limited" }, 9)).toBe(false);
      ask("approval_q", at(10), { kind: "question" });
      expect(liveStatus()?.status).toBe("question");
      close("approval_q", at(11));
      expect(signal({ set: "rate_limited" }, 12)).toBe(true);
      expect(signal({ clear: "compacting" }, 13)).toBe(false);
      expect(showSession(database, sessionId).session.status).toBe(
        "rate_limited",
      );
      expect(signal({ clear: "rate_limited" }, 14)).toBe(true);
      expect(trailFrom(skip)).toEqual([
        "working>compacting",
        "compacting>question(approval_q)",
        "question>compacting",
        "compacting>rate_limited",
        "rate_limited>working",
      ]);
    });

    it("ignores a signal for a turn that is not running, and never carries one to the next turn", () => {
      const turnId = running();
      setTurnSignal(database, { set: "rate_limited", turnId }, at(7));
      completeTurn(database, { responseText: "done", turnId }, at(8));
      expect(liveStatus()?.status).toBe("done");
      const skip = statusTrail(database, sessionId).length;
      const late = (id: string) =>
        setTurnSignal(database, { set: "compacting", turnId: id }, at(9));
      expect(late(turnId)).toBe(false);
      expect(late("turn_missing")).toBe(false);
      expect(trailFrom(skip)).toEqual([]);
      const next = send("command_send_next", "7");
      claimNextQueuedTurn(database, sessionId, at(10));
      markTurnRunning(
        database,
        { runtimeTurnId: "runtime_2", turnId: next },
        at(11),
      );
      expect(liveStatus()?.status).toBe("working");
    });

    it("keeps a signal reported before the turn is recorded as running", () => {
      activate();
      const turnId = send("command_early", "3");
      claimNextQueuedTurn(database, sessionId, at(5));
      const early = { set: "compacting", turnId } as const;
      expect(setTurnSignal(database, early, at(6))).toBe(true);
      markTurnRunning(database, { runtimeTurnId: "runtime_1", turnId }, at(7));
      expect(liveStatus()?.status).toBe("compacting");
    });

    it("reads a stored signal it does not know as an unknown status", () => {
      const turnId = running();
      inImmediateTransaction(database, () => {
        database
          .prepare(
            "UPDATE session_turns SET signal = 'thinking' WHERE turn_id = ?",
          )
          .run(turnId);
        markSessionActivity(database, sessionId, at(7));
      });
      expect(liveStatus()).toEqual({ status: "unknown" });
      expect(statusTrail(database, sessionId).at(-1)).toBe("working>unknown");
    });

    it("replaces an unreadable signal with a known status", () => {
      const turnId = running();
      const signal = (change: TurnSignalChange, second: number) =>
        setTurnSignal(database, { ...change, turnId }, at(second));
      expect(signal({ set: "unknown" }, 7)).toBe(true);
      expect(liveStatus()).toEqual({ status: "unknown" });
      expect(signal({ clear: "compacting" }, 8)).toBe(true);
      expect(liveStatus()?.status).toBe("working");
      expect(signal({ clear: "compacting" }, 9)).toBe(false);
    });

    it.each(["compacting", "rate_limited"] as const)(
      "keeps a stored %s when an unreadable signal is cleared",
      (name) => {
        const turnId = running();
        const signal = (change: TurnSignalChange, second: number) =>
          setTurnSignal(database, { ...change, turnId }, at(second));
        expect(signal({ set: name }, 7)).toBe(true);
        expect(signal({ clear: "unknown" }, 8)).toBe(false);
        expect(liveStatus()?.status).toBe(name);
      },
    );

    it("announces a Session whose checkpoint is missing once at start", () => {
      running();
      database
        .prepare("UPDATE sessions SET status = NULL, status_approval_id = NULL")
        .run();
      expect(reconcileSessionActivity(database, at(30))).toBe(1);
      expect(reconcileSessionActivity(database, at(31))).toBe(0);
      expect(statusTrail(database, sessionId).at(-1)).toBe("null>working");
    });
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
