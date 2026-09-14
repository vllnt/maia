import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, FileSystem, Schedule, Scope } from "effect";
import { describe, expect } from "vitest";

import {
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerWithAuthorizedSpawn,
} from "../../runtime/process/resource/internal-spawn.js";
import type { ResolvedManagedPiWorkerArtifact } from "../../runtime/process/resource/managed-pi-artifact.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/testing.js";

import { operationPortDatabase } from "./operation-port.test-support.js";
import { acquireManagedPiWorkerSession } from "./session-launch.js";

const entryPath = fileURLToPath(
  new URL("operation-port-process.test-support.ts", import.meta.url),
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
            expect(process.versions.node).toBe("24.19.0");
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
