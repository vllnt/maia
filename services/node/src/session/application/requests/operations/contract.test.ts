import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  steerUnsupported,
  testExecutorRegistry,
} from "../../../../testing/fake-runtimes/index.js";

import {
  activationServices,
  codingSessionsUnavailable,
  LOCAL_USER_ACTOR_ID,
  OPERATOR_CREATOR,
  requireWorktrees,
  runtimeFor,
  type SessionRequestServices,
} from "./contract.js";

describe("the session request operations contract", () => {
  it("uses the local user actor as the operator creator", () => {
    expect(OPERATOR_CREATOR).toEqual({ actorId: LOCAL_USER_ACTOR_ID });
  });

  it.effect("refuses worktree requests when coding Sessions are absent", () =>
    Effect.gen(function* () {
      const error = yield* requireWorktrees({}).pipe(Effect.flip);
      expect(error).toEqual(codingSessionsUnavailable());
      expect(error).toMatchObject({
        code: "command_not_implemented",
        message: "Coding Sessions are not enabled by this node.",
      });
    }),
  );

  it.effect("returns the worktree service when configured", () =>
    Effect.gen(function* () {
      const worktrees = {} as NonNullable<SessionRequestServices["worktrees"]>;
      expect(yield* requireWorktrees({ worktrees })).toBe(worktrees);
    }),
  );

  it("picks the Pi runtime for unbound Sessions and the registered executor runtime otherwise", () => {
    const pi = {
      activateSession: () => Effect.die("unused"),
      interruptRunningTurn: () => Effect.die("unused"),
      wakeSession: () => Effect.die("unused"),
    };
    const codex = {
      activateSession: () => Effect.die("unused"),
      interruptRunningTurn: () => Effect.die("unused"),
      observeSessions: Effect.succeed([]),
      steerRunningTurn: steerUnsupported,
      stopSession: () => Effect.succeed(true),
      wakeSession: () => Effect.void,
    };
    const executors = testExecutorRegistry({ ["codex-cli"]: codex });

    expect(runtimeFor({ executors, pi }, {})).toBe(pi);
    expect(
      runtimeFor({ executors, pi }, { executor: { kind: "codex-cli" } }),
    ).toBe(codex);
    expect(
      runtimeFor({ executors, pi }, { executor: { kind: "claude-code" } }),
    ).toBeUndefined();
  });

  it("forwards only defined optional fields to activation services", () => {
    const database = {} as SessionRequestServices["database"];
    const inspector = {} as SessionRequestServices["inspector"];
    const runtime = { maiaVersion: "0.0.0", runtimeDirectory: "/runtime" };

    expect(
      activationServices({
        database,
        inspector,
        runtime,
      }),
    ).toEqual({ database, inspector, runtime });

    expect(
      activationServices({
        database,
        hostAuthority: "enabled",
        inspector,
        runtime,
      }),
    ).toEqual({
      database,
      hostAuthority: "enabled",
      inspector,
      runtime,
    });
  });
});
