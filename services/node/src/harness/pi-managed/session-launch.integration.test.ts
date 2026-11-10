import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  makeWorkerInputFramer,
  makeWorkerOperationChannel,
  workerLineOutputLayer,
} from "@maiaos/agent/managed-worker/operation-channel";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Queue,
  Schedule,
  Scope,
} from "effect";
import { describe, expect, vi } from "vitest";

import {
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerWithAuthorizedSpawn,
} from "../../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { ResolvedManagedPiWorkerArtifact } from "../../runtime/process/resource/launch/index.js";
import { operationChannelFixture } from "../../testing/pi-managed-operation-channel.js";

import { acquireManagedPiWorkerSession } from "./session-launch.js";
import { operationPortDatabase } from "./testing/operation-port.js";

// A hang guard, as the process tests below already pass: the in-process
// cases take 1.9-2.6 s at load 12-15 on 12 CPUs, past 5 s at load 30.
vi.setConfig({ testTimeout: 15_000 });

const connect = (database: Effect.Success<typeof operationPortDatabase>) =>
  Effect.gen(function* () {
    const transport = yield* operationChannelFixture;
    const sent = yield* Queue.bounded<string>(4);
    const agent = yield* makeWorkerOperationChannel.pipe(
      Effect.provide(
        workerLineOutputLayer((line) =>
          transport
            .sendBytes(Buffer.from(line))
            .pipe(Effect.andThen(Queue.offer(sent, line)), Effect.asVoid),
        ),
      ),
    );
    const worker = yield* acquireManagedPiWorkerSession({
      ...transport.input,
      readAuthority: {
        binding: database.binding,
        database: database.operations,
      },
      sessionId: database.binding.sessionId,
      workspaceId: database.binding.workspaceId,
    });
    // Model transport disconnect notification without running a worker or provider.
    yield* Effect.forkScoped(
      Effect.exit(worker.failure).pipe(Effect.andThen(agent.close)),
    );
    const framer = makeWorkerInputFramer();
    const reply = Effect.gen(function* () {
      const bytes = yield* transport.nextWrite;
      const lines = yield* Effect.sync(() => framer.push(bytes));
      expect(lines).toHaveLength(1);
      return lines[0] ?? "";
    });
    return { agent, reply, sent: Queue.take(sent), transport, worker };
  });

it.effect(
  "uses the built transport export for a grant-authorized opaque correlated reply",
  () =>
    Effect.gen(function* () {
      expect(
        import.meta.resolve("@maiaos/agent/managed-worker/operation-channel"),
      ).toContain("/dist/managed-worker/operation-channel.js");
      const db = yield* operationPortDatabase;
      yield* db.grant;
      const c = yield* connect(db);
      const before = yield* db.state;
      const pending = yield* Effect.forkChild(
        c.agent.request({ method: "session.show" }),
      );
      const request = JSON.parse(yield* c.sent);
      expect(request).toEqual({
        method: "session.show",
        requestId: "operation-1",
        schemaVersion: "maia.agent-worker-operation/v1",
      });
      const reply = yield* c.reply;
      expect(JSON.parse(reply).requestId).toBe(request.requestId);
      expect(yield* c.agent.accept(reply)).toBe(true);
      expect(yield* Fiber.join(pending)).toEqual(yield* db.projection);
      expect(yield* db.state).toEqual(before);
    }).pipe(Effect.scoped),
);

describe.each([
  ["forged target", { method: "session.show", sessionId: "other" }],
  ["forged actor", { actorId: "actor_other", method: "session.show" }],
  ["unsupported method", { method: "session.list" }],
  ["malformed method", { method: 7 }],
  ["absent grant", { method: "session.show" }],
  ["stale session", { method: "session.show" }],
  ["stale workspace", { method: "session.show" }],
] as const)("%s", (scenario, body) => {
  it.effect(
    "fails through the acquisition decoder/receiver without reply or storage mutation",
    () =>
      Effect.gen(function* () {
        const db = yield* operationPortDatabase;
        if (scenario !== "absent grant") yield* db.grant;
        const c = yield* connect(db);
        if (scenario === "stale session") yield* db.stale("sessions");
        if (scenario === "stale workspace") yield* db.stale("workspaces");
        const before = yield* db.state;
        const pending = yield* Effect.forkChild(c.agent.request(body));
        yield* c.sent;
        expect((yield* Effect.exit(c.worker.failure))._tag).toBe("Failure");
        expect((yield* Fiber.await(pending))._tag).toBe("Failure");
        expect(yield* Queue.size(c.transport.writes)).toBe(0);
        expect(yield* db.state).toEqual(before);
        expect(
          (yield* c.agent.request({ method: "session.show" }).pipe(Effect.flip))
            .code,
        ).toBe("closed");
      }).pipe(Effect.scoped),
  );
});

it.effect(
  "caller cancellation releases Agent correlation; a real late reply cannot settle its successor",
  () =>
    Effect.gen(function* () {
      const db = yield* operationPortDatabase;
      yield* db.grant;
      const c = yield* connect(db);
      const first = yield* Effect.forkChild(
        c.agent.request({ method: "session.show" }),
      );
      yield* c.sent;
      const late = yield* c.reply;
      yield* Fiber.interrupt(first);
      const second = yield* Effect.forkChild(
        c.agent.request({ method: "session.show" }),
      );
      const sent = JSON.parse(yield* c.sent);
      expect(sent.requestId).toBe("operation-2");
      yield* c.agent.accept(late);
      expect(second.pollUnsafe()).toBeUndefined();
      const reply = yield* c.reply;
      expect(JSON.parse(reply).requestId).toBe(sent.requestId);
      yield* c.agent.accept(reply);
      expect(yield* Fiber.join(second)).toEqual(yield* db.projection);
    }).pipe(Effect.scoped),
);

describe.each(["EOF", "owner"] as const)("%s closure", (boundary) => {
  it.effect(
    "settles the Agent request, fences the port, and cleans the Node owner once",
    () =>
      Effect.gen(function* () {
        const db = yield* operationPortDatabase;
        yield* db.grant;
        const scope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
        const c = yield* connect(db).pipe(Scope.provide(scope));
        const entered = yield* Deferred.make<true>();
        const interrupted = yield* Deferred.make<true>();
        if (boundary === "owner")
          yield* c.transport.gateWrites(
            Deferred.succeed(entered, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
            ),
          );
        const pending = yield* Effect.forkChild(
          c.agent.request({ method: "session.show" }),
        );
        if (boundary === "EOF") {
          // Withhold the written reply: disconnect must settle correlation.
          yield* c.reply;
          yield* c.transport.endOutput;
        } else {
          yield* Deferred.await(entered);
          yield* Scope.close(scope, Exit.void);
          yield* Deferred.await(interrupted);
        }
        expect((yield* Fiber.await(pending))._tag).toBe("Failure");
        expect(
          (yield* c.agent.request({ method: "session.show" }).pipe(Effect.flip))
            .code,
        ).toBe("closed");
        expect(yield* c.transport.hasExited).toBe(false);
        expect(yield* Queue.size(c.transport.writes)).toBe(0);
        yield* Scope.close(scope, Exit.void);
        expect(c.transport.cleanups()).toBe(1);
      }).pipe(Effect.scoped),
  );
});

const entryPath = fileURLToPath(
  new URL("testing/operation-port-process.ts", import.meta.url),
);
const artifact = {
  entryPath,
  interpreterPath: process.execPath,
} as ResolvedManagedPiWorkerArtifact;

const report = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.exists(path).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("10 millis"),
        until: (exists) => exists,
      }),
    );
    return JSON.parse(yield* fs.readFileString(path)) as unknown;
  }).pipe(Effect.timeout("5 seconds"));

// This adapter admits the exact cooperative fixture, not a packaged Pi
// artifact or production launch permit. All child ownership stays in the shared
// test resource manager; its containment and metrics remain unqualified.
const fixtureManager = (root: string, mode: string, reportPath: string) => {
  const fixture = makeTestProcessResourceManager({ maximumActiveProcesses: 1 });
  const manager: ProcessResourceManagerWithAuthorizedSpawn = {
    ...fixture.manager,
    [processResourceManagerAuthorizedSpawn]: (request, authorization) => {
      expect(authorization?.managedPi?.artifact).toBe(artifact);
      expect(request.executable).toBe(process.execPath);
      expect(request.arguments_).toEqual([entryPath]);
      expect(request.workingDirectory).toBe(root);
      return fixture.manager.spawn({
        ...request,
        arguments_: [entryPath, mode, reportPath],
        // Native process environment keys use their platform-defined spelling.
        // eslint-disable-next-line @typescript-eslint/naming-convention
        environment: { HOME: root, TMPDIR: root, USERPROFILE: root },
      });
    },
  };
  return { ...fixture, manager };
};

const describePosix = process.platform === "win32" ? describe.skip : describe;
describePosix(
  "built operation port over real cooperative process pipes",
  () => {
    (["success", "denied", "cancel", "eof"] as const).forEach((mode) => {
      it.live(
        mode,
        () =>
          Effect.gen(function* () {
            expect(process.versions.node).toBe("24.22.1");
            expect(
              import.meta
                .resolve("@maiaos/agent/managed-worker/operation-channel"),
            ).toContain("/dist/managed-worker/operation-channel.js");
            const fs = yield* FileSystem.FileSystem;
            const root = yield* fs.makeTempDirectoryScoped({
              prefix: "maia-port-pipes-",
            });
            const reportPath = `${root}/result.json`;
            const db = yield* operationPortDatabase;
            if (mode !== "denied") yield* db.grant;
            const before = yield* db.state;
            const entered = yield* Deferred.make<true>();
            const interrupted = yield* Deferred.make<true>();
            const scope = yield* Scope.make();
            yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
            const fixture = fixtureManager(root, mode, reportPath);
            const worker = yield* acquireManagedPiWorkerSession({
              artifact,
              commandId: "real-pipes",
              manager: fixture.manager,
              readAuthority: {
                binding: db.binding,
                database:
                  mode === "cancel"
                    ? {
                        dispatchAgentSessionShow: () =>
                          Deferred.succeed(entered, true).pipe(
                            Effect.andThen(Effect.never),
                            Effect.onInterrupt(() =>
                              Deferred.succeed(interrupted, true),
                            ),
                          ),
                      }
                    : db.operations,
              },
              sessionId: db.binding.sessionId,
              workingDirectory: root,
              workspaceId: db.binding.workspaceId,
            }).pipe(Scope.provide(scope));
            expect(fixture.processes.size).toBe(1);
            const child = [...fixture.processes.values()][0];
            expect(child?.pid).toBeGreaterThan(0);
            if (mode === "success") {
              expect(yield* report(reportPath)).toEqual({
                result: yield* db.projection,
              });
            } else if (mode === "cancel") {
              yield* Deferred.await(entered);
              expect(yield* report(reportPath)).toEqual({
                cancelled: "Failure",
              });
              expect(yield* Deferred.isDone(interrupted)).toBe(false);
            } else {
              const failure = yield* worker.failure.pipe(Effect.flip);
              if (mode === "eof") {
                expect(failure.message).toContain("stdout closed");
                expect(yield* report(reportPath)).toEqual({
                  closed: "Failure",
                });
              } else {
                expect(yield* fs.exists(reportPath)).toBe(false);
              }
              expect(child?.exitCode).toBeNull();
              expect(child?.signalCode).toBeNull();
            }
            yield* Scope.close(scope, Exit.void);
            if (mode === "cancel") yield* Deferred.await(interrupted);
            expect(yield* worker.cleanup).toEqual({
              proof: "cooperative_group_complete",
              state: "clean",
            });
            expect((yield* worker.process.exit).state).toBe("exited");
            expect(fixture.processes.size).toBe(0);
            expect(child?.exitCode !== null || child?.signalCode !== null).toBe(
              true,
            );
            expect(yield* db.state).toEqual(before);
            expect((yield* Effect.exit(worker.failure))._tag).toBe("Failure");
          }).pipe(
            Effect.scoped,
            Effect.timeout("10 seconds"),
            Effect.provide(NodeFileSystem.layer),
          ),
        15_000,
      );
    });
  },
);
