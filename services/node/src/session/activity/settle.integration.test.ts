import type { DatabaseSync } from "node:sqlite";

import { Effect, Semaphore } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeApprovalService } from "../../approval/index.js";
import { keepBackgroundMarks, markBackgroundJob } from "../background/index.js";
import {
  claimQueuedSessionActivation,
  failSessionActivation,
  startSession,
} from "../storage/index.js";
import { sessionStartRequestDigest } from "../storage/record/index.js";
import {
  cancelQueuedTurn,
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  interruptTurn,
  markTurnRunning,
  turnCancelRequestDigest,
} from "../turn/storage/index.js";

import { reconcileSessionActivity } from "./index.js";
import {
  actorId,
  announced,
  at,
  checkpoint,
  openSettleWorld,
  settleHelpers,
  statusTrail,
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
    inboxItems,
    live,
    liveStatus,
    revision,
    running,
    send,
    trailFrom,
  } = settleHelpers(() => ({ database, sessionId }));
  beforeEach(() => {
    ({ database, sessionId } = openSettleWorld());
  });
  afterEach(() => {
    database.close();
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
  });
});
