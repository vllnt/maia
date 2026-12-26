import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Result } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { scheduleResumedSession } from "../../index.js";
import { makeInPlaceFixture } from "../testing/in-place.js";

import {
  codex,
  conflictOf,
  held,
  interruptTurn,
  lateFailure,
  lifecycle,
  mint,
  pair,
  pausedRecovery,
  receipts,
  resumeOvertaken,
  retryableConflict,
  sendTurn,
  sessionWrite,
  settingsEdit,
  stopsAfterSwitch,
  submit,
  whileFenced,
} from "./testing/fence.js";

describe("work that arrives while a relaunch holds the fence", () => {
  it.effect.each(["recovering", "running"] as const)(
    "refuses a rename and a turn sent to a %s Session, retryably, and the relaunch ends running",
    (start) =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        if (start === "recovering")
          yield* fx.database.claimReadySessionRecovery(fx.sessionId);

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          Effect.all([
            Effect.result(sessionWrite(fx, "session.rename")),
            Effect.result(sendTurn(fx, "cmd_send")),
          ]),
        );

        if (!Result.isSuccess(worked)) return yield* Effect.die("Work ran.");
        expect(worked.success.map(conflictOf)).toMatchObject([
          retryableConflict,
          retryableConflict,
        ]);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_session.rename", "cmd_send"])).toBe(
          1,
        );
      }),
  );

  it.effect(
    "refuses a person's interrupt of a queued turn, retryably, and the turn waits for the relaunched runtime",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const sent = yield* sendTurn(fx, "cmd_send");

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          interruptTurn(fx, sent.turn.id),
        );

        expect(conflictOf(worked)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_interrupt"])).toBe(1);
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(sent.turn.id),
        ).toEqual({ state: "queued" });
      }),
  );

  it.effect(
    "refuses a start of an idle Session, retryably, and the switch ends idle on Codex",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture({ idle: true });

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          sessionWrite(fx, "session.start"),
        );

        expect(conflictOf(worked)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)?.state).toBe("idle");
        expect(pair(fx)?.status).toBeNull();
        const { session } = yield* fx.database.showSession(fx.sessionId);
        expect(session.executor).toMatchObject({ connectionId: fx.codexConn });
        expect(receipts(fx, ["cmd_a", "cmd_session.start"])).toBe(1);
        expect(fx.activations).toHaveLength(0);
      }),
  );

  it.effect(
    "lets an archive win as a person's stop does, and the relaunch's late abort changes nothing",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          sessionWrite(fx, "session.archive"),
        );

        expect(Result.isSuccess(worked)).toBe(true);
        expect(conflictOf(relaunched)).toMatchObject({
          code: "storage_conflict",
        });
        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        expect(receipts(fx, ["cmd_a", "cmd_session.archive"])).toBe(1);
        expect(fx.activations).toHaveLength(1);
      }),
  );

  it.effect(
    "refuses its own retry while the relaunch is in flight, then replays the one receipt",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { relaunch, relaunched, worked } = yield* whileFenced(
          fx,
          (same) => submit(fx.services, same),
        );
        const replayed = yield* submit(fx.services, relaunch);

        if (!Result.isSuccess(worked)) return yield* Effect.die("Work ran.");
        expect(conflictOf(worked.success)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(Result.isSuccess(replayed) && replayed.success).toMatchObject({
          delivery: "duplicate",
        });
        expect(receipts(fx, ["cmd_a"])).toBe(1);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "ignores the replaced runtime's failure reports during and after the relaunch",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { relaunched } = yield* whileFenced(fx, () => lateFailure(fx));
        yield* lateFailure(fx);

        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );
});

describe("a resume that a relaunch's fence overtakes", () => {
  it.effect(
    "refuses the resume at its commit when the fence opened after its drain, and the relaunch ends running",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        yield* lifecycle(fx, { commandId: "cmd_stop", method: "session.stop" });
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        const resumeHold = yield* held(fx);
        const switchHold = yield* held(fx);

        const resuming = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume", method: "session.resume" },
            resumeHold.services,
          ),
        );
        yield* Deferred.await(resumeHold.entered);
        const relaunching = yield* Effect.forkChild(
          submit(switchHold.services, relaunch),
        );
        yield* Deferred.await(switchHold.entered);
        yield* Deferred.succeed(resumeHold.release, true);
        const resumed = yield* Fiber.join(resuming);
        yield* Deferred.succeed(switchHold.release, true);
        const relaunched = yield* Fiber.join(relaunching);

        expect(conflictOf(resumed)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_resume"])).toBe(1);
      }),
  );

  it.effect("restores nothing when the losing resume ended no launch", () =>
    Effect.gen(function* () {
      const fx = yield* makeInPlaceFixture();
      yield* fx.database.claimReadySessionRecovery(fx.sessionId);
      const hold = yield* held(fx);

      const resuming = yield* Effect.forkChild(
        lifecycle(
          fx,
          { commandId: "cmd_resume", method: "session.resume" },
          hold.services,
        ),
      );
      yield* Deferred.await(hold.entered);
      yield* settingsEdit(fx, "cmd_edit");
      yield* Deferred.succeed(hold.release, true);
      const resumed = yield* Fiber.join(resuming);
      yield* TestClock.adjust("60 seconds");

      expect(conflictOf(resumed)).toMatchObject(retryableConflict);
      expect(fx.activations).toHaveLength(1);
      expect(pair(fx)).toEqual({ state: "recovering", status: "recovering" });
    }),
  );
});

describe("a resume that loses its compare-and-set", () => {
  it.effect(
    "restores the recovery it cancelled when an edit overtakes it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { cancelled, resumed } = yield* resumeOvertaken(fx, 1, true);

        expect(cancelled).toBe(1);
        expect(resumed.map(conflictOf)).toMatchObject([retryableConflict]);
        expect(receipts(fx, ["cmd_edit", "cmd_resume_0"])).toBe(1);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect("resumes the Session when nothing overtakes it", () =>
    Effect.gen(function* () {
      const fx = yield* makeInPlaceFixture();

      const { cancelled, resumed } = yield* resumeOvertaken(fx, 1, false);

      expect(cancelled).toBe(1);
      expect(resumed.filter(Result.isSuccess)).toHaveLength(1);
      expect(fx.activations).toHaveLength(2);
      expect(pair(fx)).toEqual({ state: "running", status: "ready" });
    }),
  );

  it.effect(
    "restores the cancelled recovery once when two resumes lose to the same edit",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { cancelled, resumed } = yield* resumeOvertaken(fx, 2, true);

        expect(cancelled).toBe(1);
        expect(resumed.map(conflictOf)).toMatchObject([
          retryableConflict,
          retryableConflict,
        ]);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );
});

describe("a resume's restore of the recovery it cancelled", () => {
  it.effect("restores it when the resume's drain then fails", () =>
    Effect.gen(function* () {
      let stops = true;
      const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
      const recovery = yield* pausedRecovery(fx);
      yield* fx.database.claimReadySessionRecovery(fx.sessionId);
      const recovering = yield* Effect.forkChild(
        scheduleResumedSession(recovery.services, fx.sessionId),
      );
      yield* Deferred.await(recovery.entered);
      stops = false;

      const resumed = yield* lifecycle(fx, {
        commandId: "cmd_resume",
        method: "session.resume",
      });
      stops = true;
      yield* Deferred.succeed(recovery.gate, true);
      yield* Fiber.join(recovering);
      yield* TestClock.adjust("60 seconds");

      expect(conflictOf(resumed)).toMatchObject({ code: "saturated" });
      expect(recovery.cancelled()).toBe(1);
      expect(fx.activations).toHaveLength(2);
      expect(pair(fx)).toEqual({ state: "running", status: "ready" });
    }),
  );

  it.effect(
    "restores it once when the resume is interrupted after its drain ended it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const recovery = yield* pausedRecovery(fx);
        yield* fx.database.claimReadySessionRecovery(fx.sessionId);
        const hold = yield* held(fx);
        const recovering = yield* Effect.forkChild(
          scheduleResumedSession(recovery.services, fx.sessionId),
        );
        yield* Deferred.await(recovery.entered);

        const resuming = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume", method: "session.resume" },
            hold.services,
          ),
        );
        yield* Deferred.await(hold.entered);
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(resuming));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(hold.release, true);
        yield* Fiber.join(interrupting);
        yield* Fiber.join(recovering);
        yield* TestClock.adjust("60 seconds");

        expect(recovery.cancelled()).toBe(1);
        expect(receipts(fx, ["cmd_resume"])).toBe(0);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "never restores it over the launch of a second resume that won meanwhile",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const recovery = yield* pausedRecovery(fx);
        const winner = yield* pausedRecovery(fx);
        yield* fx.database.claimReadySessionRecovery(fx.sessionId);
        const hold = yield* held(fx);
        const recovering = yield* Effect.forkChild(
          scheduleResumedSession(recovery.services, fx.sessionId),
        );
        yield* Deferred.await(recovery.entered);

        const losing = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume_a", method: "session.resume" },
            hold.services,
          ),
        );
        yield* Deferred.await(hold.entered);
        const winning = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume_b", method: "session.resume" },
            winner.services,
          ),
        );
        yield* Deferred.await(winner.entered);
        yield* Deferred.succeed(hold.release, true);
        const lost = yield* Fiber.join(losing);
        yield* Deferred.succeed(winner.gate, true);
        yield* Deferred.succeed(recovery.gate, true);
        const won = yield* Fiber.join(winning);
        yield* Fiber.join(recovering);
        yield* TestClock.adjust("60 seconds");

        expect(conflictOf(lost)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(won)).toBe(true);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );
});
