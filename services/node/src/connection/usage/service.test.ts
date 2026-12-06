import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import type { Connection } from "@maiaos/protocol";
import { Effect, type Scope } from "effect";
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
      environment: {},
      manager: {} as never,
      parseStatus: () => ({ auth: "unknown" }),
      resolveExecutable: () =>
        Effect.fail(
          makeNodeRuntimeError("command_not_implemented", "No claude."),
        ),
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
  }).pipe(Effect.provide(NodeCrypto.layer));

describe("connection usage service", () => {
  it("returns a Claude account's stored snapshot, or says how it gets one", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const usage = yield* service(yield* Effect.scope);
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
          const usage = yield* service(yield* Effect.scope);
          return yield* usage.refresh({
            ...claude,
            executor: "codex-cli",
          });
        }),
      ),
    );
    expect(usage.unavailable?.reason).toBe("probe_failed");
  });

  it("signs in a Maia-managed Claude Code root alone", async () => {
    const failure = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const usage = yield* service(yield* Effect.scope);
          return yield* Effect.flip(usage.startLogin(claude, "pasted-code"));
        }),
      ),
    );
    expect(failure).toMatchObject({
      code: "configuration_invalid",
      message: "Maia signs in Maia-managed roots alone.",
    });
  });

  it("picks the vendor by the account's executor, so no flow reaches the other vendor's CLI", async () => {
    const managed: Connection = {
      ...claude,
      configRoot: { kind: "maia-managed", path: "/private/maia/state/root" },
    };
    const failures = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const usage = yield* service(yield* Effect.scope);
          return yield* Effect.forEach(
            [
              [managed, "browser"],
              [managed, "device-code"],
              [{ ...managed, executor: "codex-cli" }, "pasted-code"],
            ] as const,
            ([connection, flow]) =>
              Effect.flip(usage.startLogin(connection, flow)),
          );
        }),
      ),
    );
    expect(failures.map(({ code, message }) => ({ code, message }))).toEqual([
      {
        code: "configuration_invalid",
        message: "A Claude Code account signs in with the pasted-code flow.",
      },
      {
        code: "configuration_invalid",
        message: "A Claude Code account signs in with the pasted-code flow.",
      },
      {
        code: "configuration_invalid",
        message: "This account does not sign in with that flow.",
      },
    ]);
  });
});
