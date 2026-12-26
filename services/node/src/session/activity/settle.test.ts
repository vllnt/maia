import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { respondToApproval } from "../../approval/index.js";
import {
  inImmediateTransaction,
  noteTransactionCommand,
} from "../../storage/transaction/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  failSessionActivationRejectingTurns,
  listSessions,
  resumeSession,
  showSession,
  stopSession,
} from "../storage/index.js";
import {
  cancelQueuedTurn,
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  markTurnRunning,
  turnCancelRequestDigest,
} from "../turn/storage/index.js";

import { markSessionActivity, reconcileSessionActivity } from "./index.js";
import {
  actorId,
  announced,
  at,
  checkpoint,
  openSettleWorld,
  settleHelpers,
  trail,
} from "./testing/settle.js";

describe("session activity settling", () => {
  let database: DatabaseSync;
  let sessionId: string;
  const {
    activate,
    ask,
    close,
    expectSettled,
    lifecycle,
    live,
    running,
    send,
    touch,
  } = settleHelpers(() => ({ database, sessionId }));
  beforeEach(() => {
    ({ database, sessionId } = openSettleWorld());
  });
  afterEach(() => {
    database.close();
  });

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
});
