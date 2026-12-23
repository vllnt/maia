import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  ManagedPiWorkerCommand,
  ManagedPiWorkerEvent,
} from "@maiaos/agent/managed-worker/protocol";
import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  projectKnowledgeDeliveryFor,
  renderProjectKnowledge,
} from "../../project-knowledge/index.js";
import type {
  ProviderCredentialLease,
  ProviderCredentialLeaseAuthority,
} from "../../provider/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";
import { inspectManagedPiWorkerArtifact } from "../../runtime/process/resource/launch/index.js";
import { makeSessionRuntimeAdmission } from "../../session/runtime/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { sessionGrantFixture } from "../../testing/session-grants.js";
import type { PiManagedSessionActivationInput } from "../conversation/index.js";
import type { TurnContextSource } from "../turn-context/index.js";

import type {
  ManagedPiWorkerRequest,
  ManagedPiWorkerSession,
} from "./session-launch.js";
import { makePiManagedRuntimeService } from "./session-service.js";

const nullValue = JSON.parse("null") as null;
const roots = new Set<string>();

const privateRoot = async (): Promise<string> => {
  const created = await mkdtemp(join(tmpdir(), "maia-managed-session-"));
  roots.add(created);
  await chmod(created, 0o700);
  return realpath(created);
};

afterEach(async () => {
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const unusedManager = {} as ProcessResourceManagerService;
const artifact = inspectManagedPiWorkerArtifact({
  entryPath: fileURLToPath(import.meta.resolve("@maiaos/agent/managed-worker")),
});
const provider = {
  model: "openai-codex/gpt-5.5",
  poolId: "openai-codex",
  providerId: "openai-codex",
} as const;
const providerAuth = {
  access: "private-access-token",
  accountId: "private-account",
  expires: Date.now() + 86_400_000,
  refresh: "private-refresh-token",
  type: "oauth" as const,
};
const providerLease = (): ProviderCredentialLease => ({
  acquiredAt: new Date().toISOString(),
  credentialId: "credential_managed",
  expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  fencingEpoch: 1,
  leaseId: "lease_managed",
  model: provider.model,
  operationDigest: `sha256:${"a".repeat(64)}`,
  operationId: "lease_acquire_managed",
  ownerKind: "pi-managed-session",
  poolId: provider.poolId,
  providerId: provider.providerId,
  reason: nullValue,
  revision: 1,
  sessionId: "session_managed",
  state: "active",
  updatedAt: new Date().toISOString(),
});
const providerLeases = (
  calls: string[] = [],
): ProviderCredentialLeaseAuthority => ({
  acquire: (input) =>
    Effect.sync(() => {
      calls.push(`lease.acquire:${input.operationId}`);
      return { ...providerLease(), sessionId: input.sessionId };
    }),
  activeCredentialIds: () => Effect.succeed(new Set()),
  hydrate: (input) =>
    Effect.sync(() => {
      calls.push(`lease.hydrate:${input.leaseId}`);
      return providerAuth;
    }),
  reconcile: Effect.succeed(0),
  release: (input) =>
    Effect.sync(() => {
      calls.push(
        `lease.release:${input.leaseId}:${String(input.expectedRevision)}:${String(input.expectedFencingEpoch)}`,
      );
      return {
        ...providerLease(),
        fencingEpoch: 2,
        revision: 2,
        sessionId: input.sessionId,
        state: "released",
      };
    }),
});

const requestWith = (
  events: readonly ManagedPiWorkerEvent[],
): ManagedPiWorkerRequest => {
  let index = 0;
  return {
    close: Effect.void,
    next: Effect.sync(() => {
      const event = events[index];
      index += 1;
      if (event === undefined) throw new Error("missing fake worker event");
      return event;
    }),
  };
};

const fakeWorker = (
  commands: ManagedPiWorkerCommand[],
): ManagedPiWorkerSession => ({
  cleanup: Effect.succeed({
    proof: "cooperative_group_complete",
    state: "clean",
  }),
  failure: Effect.never,
  openRequest: (command) => {
    commands.push(command);
    if (command.type === "initialize") {
      return Effect.succeed(
        requestWith([
          {
            protocolVersion: 1,
            requestId: command.requestId,
            type: "initialized",
            workerSessionId: "worker_disposable",
          },
        ]),
      );
    }
    if (command.type === "prompt") {
      return Effect.succeed(
        requestWith([
          {
            requestId: command.requestId,
            turnId: command.turnId,
            type: "turn.started",
          },
          {
            requestId: command.requestId,
            responseText: "durable response",
            turnId: command.turnId,
            type: "turn.completed",
          },
        ]),
      );
    }
    return Effect.die(new Error("unexpected fake worker command"));
  },
  process: {} as ManagedPiWorkerSession["process"],
});

const queuedTurn = {
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "turn_managed",
  input: { text: "managed prompt" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_managed",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as Turn;

/**
 * The try numbers a resume's owner receives when capacity refuses the first
 * `refusals` admissions. `chain` hands each next try back to the runtime;
 * `supersede` resumes again a second after the first wait began.
 */
const resumeUnderRefusal = (
  refusals: number,
  mode: "chain" | "single" | "supersede",
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* Effect.promise(privateRoot);
      const inner = yield* makeSessionRuntimeAdmission();
      let seen = 0;
      const admission = {
        ...inner,
        admit: (sessionId: string) =>
          Effect.suspend(() => {
            seen += 1;
            return seen <= refusals
              ? Effect.fail(
                  makeNodeRuntimeError(
                    "saturated",
                    "Capacity is exhausted.",
                    true,
                  ),
                )
              : inner.admit(sessionId);
          }),
      };
      const service = yield* makePiManagedRuntimeService(
        {
          artifact,
          database: {} as NodeDatabaseResource,
          manager: unusedManager,
          providerLeases: providerLeases(),
        },
        {
          admission,
          openWorkerForTest: () => Effect.succeed(fakeWorker([])),
        },
      );
      const numbers: number[] = [];
      const input = (attempt: number): PiManagedSessionActivationInput => ({
        activationAttemptId: "recovering:attempt_resume",
        commandId: "command_resume",
        nodePrivateRoot: root,
        onFailed: () => Effect.void,
        onStarted: () => Effect.void,
        onUnavailable: (next) =>
          Effect.sync(() => numbers.push(next)).pipe(
            Effect.andThen(
              mode === "chain"
                ? service.activateSession(input(next))
                : Effect.void,
            ),
          ),
        provider,
        request: {
          attempt,
          kind: "resume",
          runtimeSessionId: "runtime_resume",
          runtimeThreadId: "thread_resume",
        },
        sessionId: "session_resume",
        turns: {
          beforeDispatch: () => Effect.void,
          claimNext: () => Effect.sync((): Turn | undefined => undefined),
          onCompleted: () => Effect.void,
          onFailed: () => Effect.void,
          onInterrupted: () => Effect.void,
          onStarted: () => Effect.void,
        },
        workingDirectory: root,
        workspaceId: "workspace_resume",
      });
      yield* service.activateSession(input(1));
      if (mode === "supersede") {
        yield* TestClock.adjust("1 second");
        yield* service.activateSession(input(1));
      }
      yield* Effect.forEach(Array.from({ length: 8 }), () =>
        Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
      );
      return numbers;
    }),
  ).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);

describe("managed Pi session scheduler", () => {
  it("rehydrates durable history and settles one turn in callback order", async () => {
    const root = await privateRoot();
    const commands: ManagedPiWorkerCommand[] = [];
    const callbacks: string[] = [];
    let claimed = false;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const completed = yield* Deferred.make<true>();
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {
                listManagedPiHistory: () =>
                  Effect.succeed([
                    { inputText: "prior prompt", responseText: "prior reply" },
                  ]),
              } as unknown as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: providerLeases(callbacks),
            },
            {
              openWorkerForTest: () => Effect.succeed(fakeWorker(commands)),
            },
          );
          yield* service.activateSession({
            activationAttemptId: "launching:attempt_managed",
            commandId: "command_managed",
            nodePrivateRoot: root,
            onFailed: (reason) =>
              Effect.sync(() => callbacks.push(`activation.failed:${reason}`)),
            onStarted: (binding) =>
              Effect.sync(() =>
                callbacks.push(
                  `activation.started:${binding.runtimeSessionId}:${binding.runtimeThreadId}`,
                ),
              ),
            provider,
            request: { kind: "start" },
            sessionId: "session_managed",
            turns: {
              beforeDispatch: () =>
                Effect.sync(() => callbacks.push("turn.revalidated")),
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  callbacks.push("turn.claimed");
                  return queuedTurn;
                }),
              onCompleted: ({ responseText }) =>
                Effect.sync(() => {
                  callbacks.push(`turn.completed:${responseText}`);
                }).pipe(Effect.andThen(Deferred.succeed(completed, true))),
              onFailed: ({ reason }) =>
                Effect.sync(() => callbacks.push(`turn.failed:${reason}`)),
              onInterrupted: () => Effect.void,
              onStarted: ({ runtimeTurnId }) =>
                Effect.sync(() =>
                  callbacks.push(`turn.started:${runtimeTurnId}`),
                ),
            },
            workingDirectory: root,
            workspaceId: "workspace_managed",
          });
          yield* Deferred.await(completed).pipe(Effect.timeout("2 seconds"));
        }),
      ),
    );

    expect(commands[0]).toMatchObject({
      history: [{ inputText: "prior prompt", responseText: "prior reply" }],
      model: provider.model,
      providerCredential: {
        auth: providerAuth,
        providerId: provider.providerId,
      },
      sessionId: "session_managed",
      type: "initialize",
    });
    expect(commands[1]).toMatchObject({
      text: "managed prompt",
      turnId: "turn_managed",
      type: "prompt",
    });
    expect(callbacks).toEqual([
      expect.stringMatching(/^lease\.acquire:pi\.lease\.acquire\./u),
      "lease.hydrate:lease_managed",
      "activation.started:session_managed:session_managed",
      "turn.revalidated",
      "turn.claimed",
      "turn.revalidated",
      expect.stringMatching(/^turn\.started:pi\.turn\./u),
      "turn.completed:durable response",
      "turn.revalidated",
      "lease.release:lease_managed:1:1",
    ]);
  });

  it("settles a claimed turn when start acknowledgement transport fails", async () => {
    const root = await privateRoot();
    let claimed = false;
    const failure = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const settled = yield* Deferred.make<{
            readonly reason: string;
            readonly state: string;
          }>();
          const worker = fakeWorker([]);
          const failingWorker: ManagedPiWorkerSession = {
            ...worker,
            openRequest: (command) =>
              command.type === "prompt"
                ? Effect.succeed({
                    close: Effect.void,
                    next: Effect.fail(
                      makeNodeRuntimeError(
                        "transport_failed",
                        "synthetic worker transport failure",
                      ),
                    ),
                  })
                : worker.openRequest(command),
          };
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {
                listManagedPiHistory: () => Effect.succeed([]),
              } as unknown as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: providerLeases(),
            },
            { openWorkerForTest: () => Effect.succeed(failingWorker) },
          );
          yield* service.activateSession({
            activationAttemptId: "launching:attempt_start_failure",
            commandId: "command_start_failure",
            nodePrivateRoot: root,
            onFailed: () => Effect.void,
            onStarted: () => Effect.void,
            provider,
            request: { kind: "start" },
            sessionId: "session_managed",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return queuedTurn;
                }),
              onCompleted: () => Effect.void,
              onFailed: (value) =>
                Deferred.succeed(settled, value).pipe(Effect.asVoid),
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: root,
            workspaceId: "workspace_managed",
          });
          return yield* Deferred.await(settled).pipe(
            Effect.timeout("2 seconds"),
          );
        }),
      ),
    );

    expect(failure).toEqual({
      reason: "runtime_exited",
      state: "outcome-unknown",
      turnId: "turn_managed",
    });
  });

  it("acknowledges interruption only after durable turn settlement", async () => {
    const root = await privateRoot();
    let claimed = false;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const running = yield* Deferred.make<string>();
          const interrupted = yield* Deferred.make<true>();
          const worker = fakeWorker([]);
          const interruptibleWorker: ManagedPiWorkerSession = {
            ...worker,
            openRequest: (command) => {
              if (command.type === "initialize") {
                return worker.openRequest(command);
              }
              if (command.type === "prompt") {
                let started = false;
                return Effect.succeed({
                  close: Effect.void,
                  next: Effect.suspend(() => {
                    if (started) return Effect.never;
                    started = true;
                    return Effect.succeed({
                      requestId: command.requestId,
                      turnId: command.turnId,
                      type: "turn.started" as const,
                    });
                  }),
                });
              }
              if (command.type === "interrupt") {
                return Effect.succeed(
                  requestWith([
                    {
                      requestId: command.requestId,
                      turnId: command.turnId,
                      type: "turn.interrupted",
                    },
                  ]),
                );
              }
              return Effect.die(new Error("unexpected shutdown"));
            },
          };
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {
                listManagedPiHistory: () => Effect.succeed([]),
              } as unknown as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: providerLeases(),
            },
            {
              openWorkerForTest: () => Effect.succeed(interruptibleWorker),
            },
          );
          yield* service.activateSession({
            activationAttemptId: "launching:attempt_interrupt",
            commandId: "command_interrupt",
            nodePrivateRoot: root,
            onFailed: () => Effect.void,
            onStarted: () => Effect.void,
            provider,
            request: { kind: "start" },
            sessionId: "session_managed",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return queuedTurn;
                }),
              onCompleted: () =>
                Effect.die(new Error("interrupted turn completed")),
              onFailed: () => Effect.void,
              onInterrupted: () =>
                Deferred.succeed(interrupted, true).pipe(Effect.asVoid),
              onStarted: ({ runtimeTurnId }) =>
                Deferred.succeed(running, runtimeTurnId).pipe(Effect.asVoid),
            },
            workingDirectory: root,
            workspaceId: "workspace_managed",
          });
          const runtimeTurnId = yield* Deferred.await(running).pipe(
            Effect.timeout("2 seconds"),
          );
          const acknowledgement = yield* service.interruptRunningTurn({
            runtimeTurnId,
            sessionId: "session_managed",
          });
          expect(acknowledgement).toEqual({ acknowledged: true });
          expect(yield* Deferred.isDone(interrupted)).toBe(true);
        }),
      ),
    );
  });

  // A teardown of 3050 ms is a helper whose clean proof comes at 2.95 s,
  // after 100 ms of earlier finalizers.
  it.each([
    { ended: true, teardown: 0, when: "at once" },
    { ended: true, teardown: 3050, when: "late in the helper's own wait" },
    { ended: false, teardown: 3300, when: "past the stop deadline" },
  ])(
    "stops a live activation whose worker ends $when",
    async ({ ended: inTime, teardown }) => {
      const root = await privateRoot();
      let claimed = false;

      const outcome = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const running = yield* Deferred.make<string>();
            const released = yield* Deferred.make<true>();
            const worker = fakeWorker([]);
            const busyWorker: ManagedPiWorkerSession = {
              ...worker,
              openRequest: (command) =>
                command.type === "prompt"
                  ? Effect.succeed({
                      close: Effect.void,
                      next: Effect.suspend(() =>
                        Deferred.isDone(running).pipe(
                          Effect.flatMap((started) =>
                            started
                              ? Effect.never
                              : Effect.succeed({
                                  requestId: command.requestId,
                                  turnId: command.turnId,
                                  type: "turn.started" as const,
                                }),
                          ),
                        ),
                      ),
                    })
                  : worker.openRequest(command),
            };
            const service = yield* makePiManagedRuntimeService(
              {
                artifact,
                database: {
                  listManagedPiHistory: () => Effect.succeed([]),
                } as unknown as NodeDatabaseResource,
                manager: unusedManager,
                providerLeases: providerLeases(),
              },
              {
                openWorkerForTest: () =>
                  Effect.acquireRelease(Effect.succeed(busyWorker), () =>
                    Effect.sleep(teardown).pipe(
                      Effect.andThen(Deferred.succeed(released, true)),
                    ),
                  ),
              },
            );
            yield* service.activateSession({
              activationAttemptId: "launching:attempt_stop",
              commandId: "command_stop",
              nodePrivateRoot: root,
              onFailed: () => Effect.void,
              onStarted: () => Effect.void,
              provider,
              request: { kind: "start" },
              sessionId: "session_managed",
              turns: {
                beforeDispatch: () => Effect.void,
                claimNext: () =>
                  Effect.sync(() => {
                    if (claimed) return;
                    claimed = true;
                    return queuedTurn;
                  }),
                onCompleted: () =>
                  Effect.die(new Error("stopped turn completed")),
                onFailed: () => Effect.void,
                onInterrupted: () => Effect.void,
                onStarted: ({ runtimeTurnId }) =>
                  Deferred.succeed(running, runtimeTurnId).pipe(Effect.asVoid),
              },
              workingDirectory: root,
              workspaceId: "workspace_managed",
            });
            yield* Deferred.await(running).pipe(Effect.timeout("2 seconds"));
            const stop = service.stopSession;
            if (stop === undefined) return yield* Effect.die("no stop port");
            const stopping = yield* Effect.forkChild(stop("session_managed"));
            yield* TestClock.adjust(
              processResourcePolicy.sessionStopWaitMilliseconds,
            );
            const ended = yield* Fiber.join(stopping);
            yield* TestClock.adjust(teardown);
            return {
              again: yield* stop("session_managed"),
              ended,
              released: yield* Deferred.isDone(released),
            };
          }),
        ).pipe(Effect.provide(TestClock.layer())),
      );
      expect(outcome).toEqual({ again: true, ended: inTime, released: true });
    },
  );

  it("uses a distinct acquisition replay identity for each durable activation claim", async () => {
    const root = await privateRoot();
    const calls: string[] = [];
    const runAttempt = (activationAttemptId: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const failed = yield* Deferred.make<
            "activation_failed" | "runtime_exited"
          >();
          const worker = fakeWorker([]);
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {
                listManagedPiHistory: () => Effect.succeed([]),
              } as unknown as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: providerLeases(calls),
            },
            {
              openWorkerForTest: () =>
                Effect.succeed({
                  ...worker,
                  failure: Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      "Synthetic worker exit.",
                    ),
                  ),
                }),
            },
          );
          yield* service.activateSession({
            activationAttemptId,
            commandId: "command_recovered",
            nodePrivateRoot: root,
            onFailed: (value) =>
              Deferred.succeed(failed, value).pipe(Effect.asVoid),
            onStarted: () => Effect.void,
            provider,
            request: { kind: "start" },
            sessionId: "session_managed",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () => Effect.sync((): Turn | undefined => undefined),
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: root,
            workspaceId: "workspace_managed",
          });
          yield* Deferred.await(failed).pipe(Effect.timeout("2 seconds"));
        }),
      );

    await Effect.runPromise(runAttempt("launching:2026-01-01T00:00:00.000Z"));
    await Effect.runPromise(runAttempt("recovering:2026-01-01T00:01:00.000Z"));

    const acquisitionIds = calls
      .filter((call) => call.startsWith("lease.acquire:"))
      .map((call) => call.slice("lease.acquire:".length));
    expect(acquisitionIds).toHaveLength(2);
    expect(new Set(acquisitionIds).size).toBe(2);
  });

  it("waits for an orphaned lease before resuming recovery", async () => {
    const root = await privateRoot();
    const calls: string[] = [];
    const base = providerLeases(calls);
    let acquisitions = 0;
    const authority: ProviderCredentialLeaseAuthority = {
      ...base,
      acquire: (input) => {
        acquisitions += 1;
        return acquisitions === 1
          ? Effect.fail(
              makeNodeRuntimeError(
                "storage_conflict",
                "Synthetic orphaned provider lease.",
              ),
            )
          : base.acquire(input);
      },
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const failed = yield* Deferred.make<true>();
          const started = yield* Deferred.make<true>();
          const worker = fakeWorker([]);
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {
                listManagedPiHistory: () => Effect.succeed([]),
              } as unknown as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: authority,
            },
            {
              openWorkerForTest: () =>
                Effect.succeed({
                  ...worker,
                  failure: Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      "Synthetic worker exit.",
                    ),
                  ),
                }),
              recoveryLeaseRetryMilliseconds: 1,
            },
          );
          yield* service.activateSession({
            activationAttemptId: "recovering:attempt_orphaned_lease",
            commandId: "command_orphaned_lease",
            nodePrivateRoot: root,
            onFailed: () => Deferred.succeed(failed, true).pipe(Effect.asVoid),
            onStarted: () =>
              Deferred.succeed(started, true).pipe(Effect.asVoid),
            provider,
            request: {
              kind: "resume",
              runtimeSessionId: "session_managed",
              runtimeThreadId: "session_managed",
            },
            sessionId: "session_managed",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () => Effect.sync((): Turn | undefined => undefined),
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: root,
            workspaceId: "workspace_managed",
          });
          yield* Deferred.await(failed).pipe(Effect.timeout("2 seconds"));
          expect(yield* Deferred.isDone(started)).toBe(true);
        }),
      ),
    );

    expect(acquisitions).toBe(2);
  });

  it("preserves the lease when worker cleanup is uncertain", async () => {
    const root = await privateRoot();
    const calls: string[] = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const failed = yield* Deferred.make<
            "activation_failed" | "runtime_exited"
          >();
          const worker = fakeWorker([]);
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {
                listManagedPiHistory: () => Effect.succeed([]),
              } as unknown as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: providerLeases(calls),
            },
            {
              openWorkerForTest: () =>
                Effect.succeed({
                  ...worker,
                  cleanup: Effect.succeed({
                    reason: "cleanup_unknown",
                    state: "unknown",
                  }),
                  failure: Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      "Synthetic worker exit.",
                    ),
                  ),
                }),
            },
          );
          yield* service.activateSession({
            activationAttemptId: "launching:attempt_uncertain_cleanup",
            commandId: "command_uncertain_cleanup",
            nodePrivateRoot: root,
            onFailed: (value) =>
              Deferred.succeed(failed, value).pipe(Effect.asVoid),
            onStarted: () => Effect.void,
            provider,
            request: { kind: "start" },
            sessionId: "session_managed",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () => Effect.sync((): Turn | undefined => undefined),
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: root,
            workspaceId: "workspace_managed",
          });
          yield* Deferred.await(failed).pipe(Effect.timeout("2 seconds"));
        }),
      ),
    );

    expect(calls.some((call) => call.startsWith("lease.release:"))).toBe(false);
  });

  it("releases the exact lease when private hydration fails before launch", async () => {
    const root = await privateRoot();
    const calls: string[] = [];
    let opened = false;
    const base = providerLeases(calls);
    const authority: ProviderCredentialLeaseAuthority = {
      ...base,
      hydrate: (input) =>
        Effect.sync(() => {
          calls.push(`lease.hydrate:${input.leaseId}`);
        }).pipe(
          Effect.andThen(
            Effect.fail(
              makeNodeRuntimeError(
                "resource_not_found",
                "Synthetic unavailable private credential.",
              ),
            ),
          ),
        ),
    };
    const reason = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const failed = yield* Deferred.make<
            "activation_failed" | "runtime_exited"
          >();
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {} as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: authority,
            },
            {
              openWorkerForTest: () => {
                opened = true;
                return Effect.succeed(fakeWorker([]));
              },
            },
          );
          yield* service.activateSession({
            activationAttemptId: "launching:attempt_hydration_failure",
            commandId: "command_hydration_failure",
            nodePrivateRoot: root,
            onFailed: (value) =>
              Deferred.succeed(failed, value).pipe(Effect.asVoid),
            onStarted: () =>
              Effect.die(new Error("hydration failure unexpectedly started")),
            provider,
            request: { kind: "start" },
            sessionId: "session_managed",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () => Effect.sync((): Turn | undefined => undefined),
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: root,
            workspaceId: "workspace_managed",
          });
          return yield* Deferred.await(failed).pipe(
            Effect.timeout("2 seconds"),
          );
        }),
      ),
    );

    expect(reason).toBe("activation_failed");
    expect(opened).toBe(false);
    expect(calls).toEqual([
      expect.stringMatching(/^lease\.acquire:pi\.lease\.acquire\./u),
      "lease.hydrate:lease_managed",
      "lease.release:lease_managed:1:1",
    ]);
  });

  it("fails closed before launch when a resume identity is not Maia-owned", async () => {
    const root = await privateRoot();
    let opened = false;
    const reason = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const failed = yield* Deferred.make<
            "activation_failed" | "runtime_exited"
          >();
          const service = yield* makePiManagedRuntimeService(
            {
              artifact,
              database: {} as NodeDatabaseResource,
              manager: unusedManager,
              providerLeases: providerLeases(),
            },
            {
              openWorkerForTest: () => {
                opened = true;
                return Effect.succeed(fakeWorker([]));
              },
            },
          );
          yield* service.activateSession({
            activationAttemptId: "recovering:attempt_resume",
            commandId: "command_resume",
            nodePrivateRoot: root,
            onFailed: (value) =>
              Deferred.succeed(failed, value).pipe(Effect.asVoid),
            onStarted: () =>
              Effect.die(new Error("resume unexpectedly started")),
            provider,
            request: {
              kind: "resume",
              runtimeSessionId: "legacy_runtime",
              runtimeThreadId: "legacy_thread",
            },
            sessionId: "session_resume",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () => Effect.sync((): Turn | undefined => undefined),
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: root,
            workspaceId: "workspace_resume",
          });
          return yield* Deferred.await(failed).pipe(
            Effect.timeout("2 seconds"),
          );
        }),
      ),
    );

    expect(reason).toBe("activation_failed");
    expect(opened).toBe(false);
  });
  it("hands the next try of a refused resume to its owner after a wait", async () => {
    expect(await resumeUnderRefusal(1, "single")).toEqual([2]);
  });

  it("stops after four tries when capacity stays refused", async () => {
    expect(await resumeUnderRefusal(99, "chain")).toEqual([2, 3, 4]);
  });

  it("ignores the wait of a refused resume once a newer resume is running", async () => {
    expect(await resumeUnderRefusal(1, "supersede")).toEqual([]);
  });
});

/** A source whose block names its current revision and stays due until the worker has received that revision. */
const revisionSource = (current: { revision: string }): TurnContextSource => ({
  name: "project-instructions",
  read: (delivered) =>
    Effect.succeed(
      delivered === current.revision
        ? undefined
        : {
            block: `<instructions revision="${current.revision}">`,
            revision: current.revision,
          },
    ),
});

/**
 * Activates one managed Pi Session for each entry of `sessions`, one after the
 * other in one service, each with the turns named by its texts, and answers
 * the prompt text each turn reached its worker with. `beforeClaim` runs before
 * the service claims each turn, as an edit between two turns would.
 */
const promptsOfPiSessions = (input: {
  readonly beforeClaim?: (text: string) => void;
  readonly sessions: readonly (readonly string[])[];
  readonly sources: readonly TurnContextSource[];
}) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* Effect.promise(privateRoot);
        const { database } = yield* sessionGrantFixture;
        const commands: ManagedPiWorkerCommand[] = [];
        const service = yield* makePiManagedRuntimeService(
          {
            artifact,
            database,
            manager: unusedManager,
            providerLeases: providerLeases(),
          },
          { openWorkerForTest: () => Effect.succeed(fakeWorker(commands)) },
        );
        yield* Effect.forEach(input.sessions, (texts, index) =>
          Effect.gen(function* () {
            const pending = texts.map((text, turn): Turn => ({
              ...queuedTurn,
              id: `turn_${String(index)}_${String(turn)}`,
              input: { ...queuedTurn.input, text },
            }));
            const completed = yield* Deferred.make<true>();
            let remaining = pending.length;
            yield* service.activateSession({
              activationAttemptId: `launching:attempt_${String(index)}`,
              commandId: `command_${String(index)}`,
              nodePrivateRoot: root,
              onFailed: () => Effect.void,
              onStarted: () => Effect.void,
              provider,
              request: { kind: "start" },
              sessionId: `session_managed_${String(index)}`,
              turnContext: input.sources,
              turns: {
                beforeDispatch: () => Effect.void,
                claimNext: () =>
                  Effect.sync(() => {
                    const next = pending.shift();
                    if (next !== undefined)
                      input.beforeClaim?.(next.input.text);
                    return next;
                  }),
                onCompleted: () => {
                  remaining -= 1;
                  return remaining === 0
                    ? Deferred.succeed(completed, true).pipe(Effect.asVoid)
                    : Effect.void;
                },
                onFailed: () => Effect.void,
                onInterrupted: () => Effect.void,
                onStarted: () => Effect.void,
              },
              workingDirectory: root,
              workspaceId: "workspace_managed",
            });
            yield* Deferred.await(completed).pipe(Effect.timeout("5 seconds"));
          }),
        );
        return commands.flatMap((command) =>
          command.type === "prompt" ? [command.text] : [],
        );
      }),
    ),
  );

describe("the turn context of a managed Pi Session", () => {
  it("leads the first turn of a live worker with the Project instructions, then only a changed revision", async () => {
    const current = { revision: "1" };
    const prompts = await promptsOfPiSessions({
      beforeClaim: (text) => {
        if (text === "three") current.revision = "2";
      },
      sessions: [["one", "two", "three", "four"]],
      sources: [revisionSource(current)],
    });
    expect(prompts).toEqual([
      '<instructions revision="1">\n\none',
      "two",
      '<instructions revision="2">\n\nthree',
      "four",
    ]);
  });

  it("keeps one received revision for each live worker, so a new worker receives the block again", async () => {
    const current = { revision: "1" };
    const prompts = await promptsOfPiSessions({
      sessions: [["one", "two"], ["again"]],
      sources: [revisionSource(current)],
    });
    expect(prompts).toEqual([
      '<instructions revision="1">\n\none',
      "two",
      '<instructions revision="1">\n\nagain',
    ]);
  });

  it("leads a turn with the Project knowledge after the instructions, and again only when its revision changes", async () => {
    const current = { revision: "1" };
    const knowledge = {
      files: [
        { content: "The launch code is Hawthorn.", path: "ops/launch.md" },
      ],
      projectId: "project_managed",
      revision: "1",
    };
    const prompts = await promptsOfPiSessions({
      beforeClaim: (text) => {
        if (text === "three") knowledge.revision = "2";
      },
      sessions: [["one", "two", "three"]],
      sources: [
        revisionSource(current),
        {
          name: "project-knowledge",
          read: (delivered) =>
            Effect.succeed(projectKnowledgeDeliveryFor(knowledge, delivered)),
        },
      ],
    });
    expect(prompts).toEqual([
      `<instructions revision="1">\n\n${renderProjectKnowledge({ ...knowledge, revision: "1" })}\n\none`,
      "two",
      `${renderProjectKnowledge({ ...knowledge, revision: "2" })}\n\nthree`,
    ]);
  });

  it("tells a worker that held the files once while the set stays without files, and sends the files when it fits again", async () => {
    const launchFiles = [
      { content: "The launch code is Hawthorn.", path: "ops/launch.md" },
    ];
    const vaultFiles = [
      { content: "The vault code is Juniper.", path: "ops/vault.md" },
    ];
    const knowledge = {
      files: launchFiles,
      projectId: "project_managed",
      revision: "1",
    };
    const change = (files: typeof launchFiles, revision: string) => {
      knowledge.files = files;
      knowledge.revision = revision;
    };
    const prompts = await promptsOfPiSessions({
      beforeClaim: (text) => {
        if (text === "two") change([], "2");
        if (text === "three") change([], "3");
        if (text === "four") change([], "5");
        if (text === "five") change(vaultFiles, "6");
      },
      sessions: [["one", "two", "three", "four", "five"]],
      sources: [
        {
          name: "project-knowledge",
          read: (delivered) =>
            Effect.succeed(projectKnowledgeDeliveryFor(knowledge, delivered)),
        },
      ],
    });
    expect(prompts).toEqual([
      `${renderProjectKnowledge({ ...knowledge, files: launchFiles, revision: "1" })}\n\none`,
      expect.stringMatching(
        /^<maia-project-knowledge project="project_managed" revision="2" withdrawn="true">[\s\S]*<\/maia-project-knowledge>\n\ntwo$/u,
      ),
      "three",
      "four",
      `${renderProjectKnowledge({ ...knowledge, files: vaultFiles, revision: "6" })}\n\nfive`,
    ]);
  });

  it("sends the turn text unchanged when no source has a block", async () => {
    expect(
      await promptsOfPiSessions({ sessions: [["one", "two"]], sources: [] }),
    ).toEqual(["one", "two"]);
  });
});
