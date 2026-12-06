import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type { Connection } from "@maiaos/protocol";
import { Effect, Layer, type Scope } from "effect";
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

const platform = Layer.merge(
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
  NodeCrypto.layer,
);

const service = (scope: Scope.Scope) =>
  makeConnectionUsageService({
    claude: {
      environment: {},
      manager: {} as never,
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
  }).pipe(Effect.provide(platform));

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
});
