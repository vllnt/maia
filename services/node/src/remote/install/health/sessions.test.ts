import { existsSync } from "node:fs";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { MaiaClientError } from "@maiaos/sdk";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { localHostLayer } from "../../testing/host.js";
import { RemoteInstallError } from "../step/index.js";
import { sshAnswering } from "../testing/ssh.js";

import { recoverByRollback } from "./recovery.js";
import { awaitSessionsBack, readPages, readSessionStates } from "./sessions.js";
import { home, useBridgeNode, writeLauncher } from "./testing/bridge-node.js";

describe("readiness over the bridge", () => {
  useBridgeNode();

  it.live(
    "lists the Node's Sessions over the bridge and fails an update that lost one",
    () =>
      Effect.gen(function* () {
        const launcher = join(home.home, "sessions-launcher");
        yield* Effect.promise(() => writeLauncher(launcher));
        const listed = yield* readSessionStates(launcher).pipe(
          Effect.provide(localHostLayer(home)),
        );
        expect(listed.size).toBe(0);
        yield* awaitSessionsBack(launcher, []).pipe(
          Effect.provide(localHostLayer(home)),
        );
        const lost = yield* awaitSessionsBack(launcher, ["ses_gone"]).pipe(
          Effect.flip,
          Effect.provide(localHostLayer(home)),
        );
        expect(lost).toMatchObject({ code: "not_ready" });
        expect(lost.message).toContain("ses_gone is no longer alive");
      }),
    30_000,
  );

  it.live(
    "keeps asking after the bridge answers that no Node is ready yet",
    () =>
      Effect.gen(function* () {
        const launcher = join(home.home, "restarting-launcher");
        const flag = join(home.home, "restarting-answered");
        const frame = JSON.stringify({
          message: "no Node",
          protocol: "maia.node.stdio/v1",
          reason: "node_unavailable",
          type: "unavailable",
        });
        yield* Effect.promise(() =>
          writeLauncher(
            launcher,
            `if [ ! -e '${flag}' ]; then : > '${flag}'; printf '%s\\n' '${frame}'; exit 0; fi\n`,
          ),
        );
        const error = yield* awaitSessionsBack(launcher, ["ses_gone"]).pipe(
          Effect.flip,
          Effect.provide(localHostLayer(home)),
        );
        expect(existsSync(flag)).toBe(true);
        expect(error.message).toContain("ses_gone is no longer alive");
        expect(error.message).not.toContain("node_unavailable");
      }),
    30_000,
  );

  it.live(
    "rolls back to the old release when the Session check loses a Session",
    () =>
      Effect.gen(function* () {
        const launcher = join(home.home, "rollback-launcher");
        yield* Effect.promise(() => writeLauncher(launcher));
        let rollbacks = 0;
        const error = yield* recoverByRollback(
          awaitSessionsBack(launcher, ["ses_gone"]),
          Effect.sync(() => {
            rollbacks += 1;
            return { to: "0.1.0-old" };
          }),
          { from: "0.2.0-new", to: "0.1.0-old" },
        ).pipe(Effect.flip, Effect.provide(localHostLayer(home)));
        expect(rollbacks).toBe(1);
        expect(error.code).toBe("rolled_back");
        expect(error.message).toContain("0.1.0-old");
        expect(error.detail).toContain("ses_gone is no longer alive");
      }),
    30_000,
  );
});

const waitWith = (read: () => ReturnType<typeof readSessionStates>) =>
  awaitSessionsBack("unused", ["ses_a"], read).pipe(
    Effect.provide(sshAnswering(0, "")),
    Effect.forkChild,
  );

const listFailing = (failure: MaiaClientError) => {
  let asked = 0;
  return {
    asked: () => asked,
    read: () =>
      readPages(
        () =>
          Effect.suspend(() => {
            asked += 1;
            return Effect.fail(failure);
          }),
        { page: 0, states: new Map<string, string>() },
      ),
  };
};

describe("waiting for the Sessions after a restart", () => {
  const unanswered = new RemoteInstallError({
    code: "not_ready",
    message: "The Node did not list its Sessions.",
  });
  it.effect("keeps asking while the Node does not list its Sessions", () =>
    Effect.gen(function* () {
      let asked = 0;
      const fiber = yield* waitWith(() =>
        Effect.suspend(() => {
          asked += 1;
          return asked < 3
            ? Effect.fail(unanswered)
            : Effect.succeed(new Map([["ses_a", "idle"]]));
        }),
      );
      yield* TestClock.adjust("4 seconds");
      yield* Fiber.join(fiber);
      expect(asked).toBe(3);
    }),
  );

  it.effect("names the last reason when the list never answers", () =>
    Effect.gen(function* () {
      const fiber = yield* waitWith(() => Effect.fail(unanswered));
      yield* TestClock.adjust("121 seconds");
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(error.code).toBe("not_ready");
      expect(error.message).toContain(
        "did not recover within the deadline. Last check: The Node did not list its Sessions.",
      );
    }),
  );

  it.effect(
    "fails at once, with its cause, when the Node refuses the list",
    () =>
      Effect.gen(function* () {
        const failing = listFailing(
          new MaiaClientError("remote_error", "The request is not allowed.", {
            remoteError: {
              code: "command_not_implemented",
              message: "The request is not allowed.",
              retryable: false,
            },
          }),
        );
        const fiber = yield* waitWith(failing.read);
        const error = yield* Effect.flip(Fiber.join(fiber));
        expect(failing.asked()).toBe(1);
        expect(error.code).toBe("step_failed");
        expect(error.message).toContain(
          "remote_error: The request is not allowed.",
        );
      }),
  );

  it.effect("keeps asking after an unknown outcome until the deadline", () =>
    Effect.gen(function* () {
      const failing = listFailing(
        new MaiaClientError(
          "outcome_unknown",
          "The bridged request outcome is unknown.",
        ),
      );
      const fiber = yield* waitWith(failing.read);
      yield* TestClock.adjust("5 seconds");
      expect(failing.asked()).toBeGreaterThan(1);
      yield* TestClock.adjust("121 seconds");
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(error.message).toContain("outcome_unknown");
    }),
  );

  it.effect("reads a lost Session once and does not wait for it", () =>
    Effect.gen(function* () {
      let asked = 0;
      const fiber = yield* waitWith(() =>
        Effect.suspend(() => {
          asked += 1;
          return Effect.succeed(new Map<string, string>());
        }),
      );
      yield* TestClock.adjust("121 seconds");
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(asked).toBe(1);
      expect(error.message).toContain("ses_a is no longer alive");
    }),
  );

  it.effect("fails at once when the list itself is refused", () =>
    Effect.gen(function* () {
      const refused = new RemoteInstallError({
        code: "step_failed",
        message: "Too many live Sessions to check.",
      });
      const fiber = yield* waitWith(() => Effect.fail(refused));
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(error.code).toBe("step_failed");
    }),
  );
});
