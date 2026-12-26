import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { sessionTestRecordedAt } from "../../../testing/database/index.js";
import { executeSessionRequest } from "../../index.js";
import { sendTurnRequest } from "../../turn/application/index.js";

import { makeInPlaceFixture } from "./testing/in-place.js";
import { actorId } from "./testing/node-database.js";

describe("SW1a2 in-place switch, Goal migration, Pi parity and durable fence", () => {
  it.effect(
    "enforces pre-switch fence, preserves paused/budget/drift and queued turns on sync/async launch failure, replays commandId before mutable checks, marks Session stopped on teardown timeout, and advances stop_revision monotonically",
    () =>
      Effect.gen(function* () {
        let stopAllowed = true;
        let failLaunch: "async" | "sync" | false = false;
        const fx = yield* makeInPlaceFixture({
          failNextLaunch: () => failLaunch,
          stopResult: () => stopAllowed,
        });
        const sid = fx.sessionId;
        const target = {
          connectionId: fx.codexConn,
          executor: EXECUTOR_IDS.codex,
        };

        // 1. Refuse while a turn is running/dispatching.
        const { session: s0 } = yield* fx.database.showSession(sid);
        const sent = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_active_turn",
              expectedRevision: s0.revision,
              input: { text: "In flight.", type: "text" },
              sessionId: sid,
            },
          },
          actorId,
        );
        const act0 = fx.activations[0];
        if (!act0) return yield* Effect.die("Activation expected.");
        const claimed = yield* act0.input.turns.claimNext();
        expect(claimed?.id).toBe(sent.turn.id);
        const busyRefusal = yield* Effect.flip(
          executeSessionRequest(fx.services, {
            method: "session.switch.preview",
            parameters: {
              commandId: "cmd_busy_sw",
              mode: "in-place",
              sessionId: sid,
              target,
            },
          }),
        );
        expect(busyRefusal.code).toBe("storage_conflict");
        yield* act0.input.turns.onStarted({
          runtimeTurnId: "rt_busy",
          turnId: sent.turn.id,
        });
        yield* act0.input.turns.onCompleted({
          responseText: "Done.",
          turnId: sent.turn.id,
        });

        // 2. Refuse queued /goal command.
        const { session: s1 } = yield* fx.database.showSession(sid);
        const badTurn = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_bad_goal_q",
              expectedRevision: s1.revision,
              input: { text: "/goal clear", type: "text" },
              sessionId: sid,
            },
          },
          actorId,
        );
        expect(
          (yield* Effect.flip(
            executeSessionRequest(fx.services, {
              method: "session.switch.preview",
              parameters: {
                commandId: "cmd_q_goal",
                mode: "in-place",
                sessionId: sid,
                target,
              },
            }),
          )).code,
        ).toBe("storage_conflict");
        fx.rawDb
          .prepare("DELETE FROM session_turns WHERE turn_id = ?")
          .run(badTurn.turn.id);

        // 3. Set a paused + open-drift Goal and verify teardown timeout is retryable without mutating revision.
        yield* fx.database.executeGoalRequest(actorId, {
          method: "goal.set",
          parameters: {
            budget: { limit: 1, unit: "turns" },
            commandId: "cmd_g_fence",
            sessionId: sid,
            text: "Paused goal.",
          },
        });
        fx.rawDb
          .prepare(
            "UPDATE session_goals SET state = 'paused', paused_by = 'cmd_pause_1', budget_used = 1 WHERE session_id = ?",
          )
          .run(sid);
        fx.rawDb
          .prepare(
            `INSERT INTO session_drift_states(session_id, kind, rule, holder_id, raised_at)
             VALUES (?, 'drift', 'D1', ?, ?)`,
          )
          .run(sid, sid, sessionTestRecordedAt);

        // Queue an ordinary turn before the switch so we verify it survives BOTH async and sync launch failures!
        const { session: beforeQueue } = yield* fx.database.showSession(sid);
        const preservedTurn = yield* sendTurnRequest(
          fx.services,
          {
            method: "turn.send",
            parameters: {
              commandId: "cmd_preserved_q",
              expectedRevision: beforeQueue.revision,
              input: {
                text: "Queued before switch launch failure.",
                type: "text",
              },
              sessionId: sid,
            },
          },
          actorId,
        );
        const minted = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_fence",
            mode: "in-place",
            sessionId: sid,
            target,
          },
        });
        if (minted.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        const confirmParameters = {
          commandId: minted.commandId,
          expectedRevision: minted.expectedRevision,
          inputDigest: minted.inputDigest,
          mode: "in-place" as const,
          proof: minted.proof,
          sessionId: minted.sessionId,
          target: minted.target,
          validUntil: minted.validUntil,
        };

        // Teardown timeout -> retryable saturated, Session marked stopped (no zombie running/ready even when slow teardown finishes asynchronously!).
        stopAllowed = false;
        const timedOut = yield* Effect.flip(
          executeSessionRequest(fx.services, {
            method: "session.switch.confirm",
            parameters: confirmParameters,
          }),
        );
        expect(timedOut).toMatchObject({ code: "saturated", retryable: true });
        expect((yield* fx.database.showSession(sid)).session.state).toBe(
          "stopped",
        );
        expect(
          fx.rawDb
            .prepare(
              "SELECT status FROM session_runtime_activations WHERE session_id = ?",
            )
            .get(sid),
        ).toEqual({ status: "stopped" });
        const timeoutEvents = yield* fx.database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 32,
          sessionId: sid,
        });
        expect(timeoutEvents.items.at(-1)?.eventType).toBe("session.stopped");
        // Simulate the slow runtime finishing its shutdown after the 3 s teardown deadline: stale exit callback changes nothing and queued turn survives.
        yield* act0.input.onFailed("runtime_exited");
        expect((yield* fx.database.showSession(sid)).session.state).toBe(
          "stopped",
        );
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(preservedTurn.turn.id),
        ).toEqual({ state: "queued" });
        const stopRevAfterTimeout = BigInt(
          String(
            fx.rawDb
              .prepare(
                "SELECT CAST(COALESCE(stop_revision, 0) AS TEXT) AS v FROM sessions WHERE session_id = ?",
              )
              .get(sid)?.v,
          ),
        );

        // Retry with a fresh preview at the stopped revision once teardown finished, with ASYNC post-commit launch failure -> rests in failed with Goal, queued turn & pending handoff intact!
        stopAllowed = true;
        failLaunch = "async";
        const retryPreview = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_fence",
            mode: "in-place",
            sessionId: sid,
            target,
          },
        });
        if (retryPreview.method !== "session.switch.preview")
          return yield* Effect.die("Retry preview expected.");
        const retryConfirmParameters = {
          commandId: retryPreview.commandId,
          expectedRevision: retryPreview.expectedRevision,
          inputDigest: retryPreview.inputDigest,
          mode: "in-place" as const,
          proof: retryPreview.proof,
          sessionId: retryPreview.sessionId,
          target: retryPreview.target,
          validUntil: retryPreview.validUntil,
        };
        const committed = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: retryConfirmParameters,
        });
        expect(committed.method).toBe("session.switch.confirm");
        expect((yield* fx.database.showSession(sid)).session.state).toBe(
          "failed",
        );
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(preservedTurn.turn.id),
        ).toEqual({ state: "queued" });

        // Goal pause lock, budget state and drift state survive switch intact.
        const goalRow = fx.rawDb
          .prepare(
            "SELECT state, paused_by AS pausedBy, budget_used AS budgetUsed, budget_limit AS budgetLimit FROM session_goals WHERE session_id = ?",
          )
          .get(sid);
        expect(goalRow).toEqual({
          budgetLimit: 1,
          budgetUsed: 1,
          pausedBy: "cmd_pause_1",
          state: "paused",
        });
        expect(
          fx.rawDb
            .prepare(
              "SELECT kind, rule FROM session_drift_states WHERE session_id = ?",
            )
            .get(sid),
        ).toEqual({ kind: "drift", rule: "D1" });

        // 4. commandId replay succeeds BEFORE mutable-state checks even after revision moved and preview expired!
        yield* TestClock.adjust("5 minutes");
        const replayed = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: retryConfirmParameters,
        });
        expect(replayed).toMatchObject({
          delivery: "duplicate",
          method: "session.switch.confirm",
          mode: "in-place",
        });

        // 4b. SYNC post-commit launch failure (compensating switch back to Claude): returns committed receipt without throwing, keeps queued turn & handoff intact!
        failLaunch = "sync";
        const syncPreview = yield* executeSessionRequest(fx.services, {
          method: "session.switch.preview",
          parameters: {
            commandId: "cmd_sw_sync_fail",
            mode: "in-place",
            sessionId: sid,
            target: {
              connectionId: fx.claudeConn,
              executor: EXECUTOR_IDS.claudeCode,
            },
          },
        });
        if (syncPreview.method !== "session.switch.preview")
          return yield* Effect.die("Preview expected.");
        const syncCommitted = yield* executeSessionRequest(fx.services, {
          method: "session.switch.confirm",
          parameters: {
            commandId: syncPreview.commandId,
            expectedRevision: syncPreview.expectedRevision,
            inputDigest: syncPreview.inputDigest,
            mode: "in-place",
            proof: syncPreview.proof,
            sessionId: syncPreview.sessionId,
            target: syncPreview.target,
            validUntil: syncPreview.validUntil,
          },
        });
        expect(syncCommitted).toMatchObject({
          delivery: "new",
          method: "session.switch.confirm",
          mode: "in-place",
          receipt: { state: "succeeded" },
          session: { state: "failed" },
        });
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(preservedTurn.turn.id),
        ).toEqual({ state: "queued" });

        // 5. Resume after failed launch succeeds, delivers the preserved queued turn with switch handoff, and lost-ack leaves pending handoff unconsumed until turn.started!
        failLaunch = false;
        const { session: failedSession } = yield* fx.database.showSession(sid);
        yield* executeSessionRequest(fx.services, {
          method: "session.resume",
          parameters: {
            commandId: "cmd_resume_after_fail",
            expectedRevision: failedSession.revision,
            sessionId: sid,
          },
        });
        const resumedAct = fx.activations.at(-1);
        if (!resumedAct)
          return yield* Effect.die("Resumed activation expected.");
        // Unpause & lift budget so we can claim the preserved queued turn and verify lost-ack handoff recovery.
        fx.rawDb
          .prepare(
            "UPDATE session_goals SET state = 'active', paused_by = NULL, budget_limit = 5 WHERE session_id = ?",
          )
          .run(sid);
        // Claim WITHOUT calling onStarted -> handoff remains pending.
        const firstClaim = yield* resumedAct.input.turns.claimNext();
        expect(firstClaim?.id).toBe(preservedTurn.turn.id);
        expect(firstClaim?.input.text).toContain(
          "switched codex-cli -> claude-code",
        );
        const stillPending = yield* fx.database.readSessionRestartHandoff({
          isDeclaredCommand: () => false,
          sessionId: sid,
        });
        expect(stillPending?.switched).toEqual({
          from: { executor: EXECUTOR_IDS.codex },
          to: { executor: EXECUTOR_IDS.claudeCode },
        });
        // Durable turn.started consumes the pending handoff.
        yield* resumedAct.input.turns.onStarted({
          runtimeTurnId: "rt_ack",
          turnId: firstClaim?.id ?? "",
        });
        const consumed = yield* fx.database.readSessionRestartHandoff({
          isDeclaredCommand: () => false,
          sessionId: sid,
        });
        expect(consumed).toBeUndefined();

        // 6. Later session.stop after repeated switch fences advances stop_revision strictly monotonically!
        const { session: beforeStop } = yield* fx.database.showSession(sid);
        yield* executeSessionRequest(fx.services, {
          method: "session.stop",
          parameters: {
            commandId: "cmd_stop_after_fence",
            expectedRevision: beforeStop.revision,
            sessionId: sid,
          },
        });
        const stopRevAfterStop = BigInt(
          String(
            fx.rawDb
              .prepare(
                "SELECT CAST(COALESCE(stop_revision, 0) AS TEXT) AS v FROM sessions WHERE session_id = ?",
              )
              .get(sid)?.v,
          ),
        );
        expect(stopRevAfterStop > stopRevAfterTimeout).toBe(true);
      }),
  );
});
