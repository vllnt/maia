import type { Connection } from "@maiaos/protocol";
import { Effect, Redacted, type Scope } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { makeConnectionUsageService } from "./service.js";

const nil = JSON.parse("null") as null;
const claude: Connection = {
  configRoot: { kind: "system-default" },
  connectionId: "connection_claude",
  createdAt: "2026-10-01T00:00:00.000Z",
  executor: "claude-code",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "claude-1",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

const service = (scope: Scope.Scope) =>
  makeConnectionUsageService({
    claude: {
      crypto: {} as never,
      environment: {},
      resolveExecutable: () =>
        Effect.fail(
          makeNodeRuntimeError("command_not_implemented", "No claude."),
        ),
      spawner: {} as never,
    },
    codex: {
      environment: {},
      maiaVersion: "0.0.0",
      manager: {} as never,
      resolveExecutable: () =>
        Effect.fail(
          makeNodeRuntimeError("command_not_implemented", "No codex."),
        ),
    },
    nodePrivateRoot: "/private/maia/state",
    recordUsage: () => Effect.void,
    scope,
  });

describe("connection usage service", () => {
  it("returns a Claude account's stored snapshot, or says how it gets one", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const usage = service(yield* Effect.scope);
          const stored = {
            checkedAt: "2026-10-01T10:00:00.000Z",
            windows: [
              { id: "five_hour", kind: "session" as const, usedPercent: 20 },
            ],
          };
          return {
            idle: yield* usage.refresh(claude),
            stored: yield* usage.refresh({ ...claude, usage: stored }),
          };
        }),
      ),
    );
    expect(result.idle.unavailable).toEqual({
      message: "Claude usage is read while a Session runs on this account.",
      reason: "unsupported",
    });
    expect(result.stored.windows).toEqual([
      { id: "five_hour", kind: "session", usedPercent: 20 },
    ]);
  });

  it("reports a Codex probe that cannot start instead of failing", async () => {
    const usage = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          return yield* service(yield* Effect.scope).refresh({
            ...claude,
            executor: "codex-cli",
          });
        }),
      ),
    );
    expect(usage.unavailable?.reason).toBe("probe_failed");
  });

  it("refuses a flow that does not fit the account before it starts anything", async () => {
    const failures = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const usage = service(yield* Effect.scope);
          return yield* Effect.all([
            Effect.flip(usage.startLogin(claude, "browser")),
            Effect.flip(
              usage.startLogin(
                { ...claude, executor: "codex-cli" },
                "pasted-code",
              ),
            ),
            Effect.flip(
              usage.completeLogin(
                { ...claude, executor: "codex-cli" },
                "login_01",
                Redacted.make("code"),
              ),
            ),
          ]);
        }),
      ),
    );
    failures.forEach((failure) => {
      expect(failure).toMatchObject({
        code: "configuration_invalid",
        message: "This sign-in flow does not fit this account.",
      });
    });
  });
});
