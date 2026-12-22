import { join } from "node:path";

import { it } from "@effect/vitest";
import { Deferred, Duration, Effect, Fiber, Redacted } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { validateProcessLaunch } from "../../runtime/process/resource/contract/index.js";

import {
  fixture,
  GOOD_CODE,
  HANGING_CODE,
  numbers,
  passTime,
  platform,
  read,
  running,
  serviceFor,
  settleFibers,
  withDeadline,
} from "./testing/login-fixture.js";

describe("a Claude Code sign-in finished by a pasted code", () => {
  it.effect("fails plainly when the CLI exits before it prints a link", () =>
    Effect.gen(function* () {
      const made = yield* fixture({ mode: "silent" });
      const logins = yield* serviceFor(made);
      const failure = yield* Effect.flip(logins.start(made.target));
      expect(failure).toMatchObject({
        code: "transport_failed",
        message:
          "Claude Code did not print a sign-in link. Start sign-in again.",
      });
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "says why the manager refused the CLI instead of blaming a missing link",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const refusal = makeNodeRuntimeError(
          "saturated",
          "The Node runs as many processes as it allows.",
        );
        const logins = yield* serviceFor(made, {
          manager: { ...made.manager, spawn: () => Effect.fail(refusal) },
        });
        const failure = yield* Effect.flip(logins.start(made.target));
        expect(failure).toMatchObject({
          code: "saturated",
          message: "The Node runs as many processes as it allows.",
        });
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "runs the CLI under the process manager as the sign-in owner, which ends its whole tree when the Node's scope closes",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const login = yield* Effect.scoped(
          Effect.gen(function* () {
            const logins = yield* serviceFor(made);
            const started = yield* logins.start(made.target);
            expect(made.managed.processes.size).toBe(1);
            return started;
          }),
        );
        expect(made.launches).toHaveLength(1);
        made.launches.forEach((launch) => {
          expect(launch.owner).toEqual({
            commandId: `connection.login.${login.loginId}`,
            kind: "claude-code-login",
          });
          expect(launch.standardInput).toBe("pipe");
          expect(validateProcessLaunch(launch)).toBeUndefined();
        });
        expect(made.managed.processes.size).toBe(0);
        const pids = [
          ...(yield* numbers(join(made.records, "login.pid"))),
          ...(yield* numbers(join(made.records, "child.pid"))),
        ];
        expect(pids).toHaveLength(2);
        expect(pids.filter(running)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "ends an older sign-in's CLI before a newer one starts, says so to its code, and ends one on request",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const first = yield* logins.start(made.target);
        const second = yield* logins.start(made.target);
        const [firstPid] = yield* numbers(join(made.records, "login.pid"));
        expect(running(firstPid ?? 0)).toBe(false);
        expect(yield* read(join(made.records, "overlap"))).toBe("");
        const stale = yield* Effect.flip(
          logins.complete(
            made.target.connectionId,
            first.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        expect(stale).toMatchObject({
          code: "resource_not_found",
          message:
            "This sign-in was replaced by a newer sign-in. Use the newest link.",
        });
        yield* logins.complete(
          made.target.connectionId,
          second.loginId,
          Redacted.make(GOOD_CODE),
        );
        const third = yield* logins.start(made.target);
        yield* logins.end(made.target.connectionId, third.loginId);
        const ended = yield* Effect.flip(
          logins.complete(
            made.target.connectionId,
            third.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        expect(ended.code).toBe("resource_not_found");
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "keeps the waiting sign-in when a newer start cannot resolve the approved binary",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const revoked = makeNodeRuntimeError(
          "configuration_invalid",
          "The Claude Code approval was revoked.",
        );
        const approval = { revoked: false };
        const logins = yield* serviceFor(made, {
          resolveGate: Effect.suspend(() =>
            approval.revoked ? Effect.fail(revoked) : Effect.void,
          ),
        });
        const first = yield* logins.start(made.target);
        approval.revoked = true;
        expect(yield* Effect.flip(logins.start(made.target))).toBe(revoked);
        yield* logins.complete(
          made.target.connectionId,
          first.loginId,
          Redacted.make(GOOD_CODE),
        );
        expect(yield* read(join(made.records, "codes"))).toBe(`${GOOD_CODE}\n`);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "runs two starts of one account one after the other under its lock, so one CLI at a time owns the root",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        // Each start yields while it resolves the binary, so the other could run meanwhile.
        const logins = yield* serviceFor(made, { resolveGate: settleFibers });
        const start = logins.serialize(
          made.target.connectionId,
          logins.start(made.target),
        );
        yield* Effect.all([start, start], { concurrency: "unbounded" });
        const pids = yield* numbers(join(made.records, "login.pid"));
        expect(pids).toHaveLength(2);
        expect(pids.filter(running)).toHaveLength(1);
        expect(yield* read(join(made.records, "overlap"))).toBe("");
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );
});

describe("a Claude Code sign-in's deadlines", () => {
  it.effect("fails a start whose CLI never prints a link", () =>
    Effect.gen(function* () {
      const made = yield* fixture({ mode: "mute" });
      const logins = yield* serviceFor(made);
      const started = yield* Effect.forkChild(logins.start(made.target));
      yield* withDeadline(Deferred.await(made.events.spawned));
      yield* passTime("13 seconds");
      const failure = yield* withDeadline(Effect.flip(Fiber.join(started)));
      expect(failure).toMatchObject({
        code: "transport_failed",
        message:
          "Claude Code did not print a sign-in link. Start sign-in again.",
      });
      const pids = yield* numbers(join(made.records, "login.pid"));
      expect(pids.filter(running)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "ends the CLI of a start cut short while it waits for the link",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture({ mode: "mute" });
        const logins = yield* serviceFor(made);
        const started = yield* Effect.forkChild(logins.start(made.target));
        yield* withDeadline(Deferred.await(made.events.spawned));
        const pids = [...made.managed.processes.values()].map(({ pid }) => pid);
        expect(pids).toHaveLength(1);
        expect(pids.filter((pid) => pid !== undefined && running(pid))).toEqual(
          pids,
        );
        yield* settleFibers;
        yield* withDeadline(Fiber.interrupt(started));
        expect(pids.filter((pid) => pid !== undefined && running(pid))).toEqual(
          [],
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "fails closed when the status read outlasts its deadline after the CLI signed in",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture({ mode: "slowStatus" });
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        const finishing = yield* Effect.forkChild(
          logins.complete(
            made.target.connectionId,
            login.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        yield* withDeadline(Deferred.await(made.events.statusSpawned));
        yield* passTime("6 seconds");
        const failure = yield* withDeadline(Effect.flip(Fiber.join(finishing)));
        expect(failure).toMatchObject({
          code: "transport_failed",
          message:
            "Claude Code finished, but the Node could not confirm the sign-in. Check the account before you use it.",
        });
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("fails a completion whose CLI takes the code and never exits", () =>
    Effect.gen(function* () {
      const made = yield* fixture();
      const logins = yield* serviceFor(made);
      const login = yield* logins.start(made.target);
      const finishing = yield* Effect.forkChild(
        logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(HANGING_CODE),
        ),
      );
      yield* withDeadline(Deferred.await(made.events.inputClosed));
      yield* passTime("16 seconds");
      const failure = yield* withDeadline(Effect.flip(Fiber.join(finishing)));
      expect(failure).toMatchObject({
        code: "configuration_invalid",
        message: "Claude Code could not finish sign-in. Start sign-in again.",
      });
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("ends the CLI once the code's wait passes", () =>
    Effect.gen(function* () {
      const made = yield* fixture();
      const logins = yield* serviceFor(made);
      const login = yield* logins.start(made.target);
      yield* passTime(Duration.minutes(15));
      // A code that came in time would sign in; this one comes after the wait.
      // The completion runs on the test clock; a real-time deadline bounds the wait for it.
      const completing = yield* Effect.forkChild(
        logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(GOOD_CODE),
        ),
      );
      const late = yield* withDeadline(Effect.flip(Fiber.join(completing)));
      expect(late).toMatchObject({
        code: "configuration_invalid",
        message: "Claude Code could not finish sign-in. Start sign-in again.",
      });
      expect(yield* read(join(made.records, "codes"))).toBe("");
      const pids = yield* numbers(join(made.records, "login.pid"));
      expect(pids.filter(running)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );
});
