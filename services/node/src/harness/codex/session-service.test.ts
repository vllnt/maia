import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Deferred, Effect, Option, Predicate } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors.js";
import type { ProcessGroupKill } from "../../runtime/process/owned-tree.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/testing.js";

import type { CodexSessionBinding } from "./session-protocol.js";
import {
  type CodexSessionActivationInput,
  type CodexSessionScheduler,
  type CodexSessionSupervisionFailureHandler,
  makeCodexSessionScheduler,
} from "./session-service.js";
import type { CodexSessionActivationRequest } from "./session-transport.js";

const DRIVER_SOURCE = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const startDescendant = (receiptName) => {
  const descendant = spawn(process.execPath, ["--eval", "setInterval(() => undefined, 1000)"], { stdio: ["ignore", process.stdout, "ignore"] });
  writeFileSync(join(process.cwd(), receiptName), JSON.stringify({ descendantId: descendant.pid, processId: process.pid }), { encoding: "utf8", flag: "wx", mode: 0o600 });
};
let buffer = "";
let initialized = false;
let initializedResponseSent = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const value = JSON.parse(line);
    if (value.method === "initialize") {
      process.stdout.write(JSON.stringify({ id: 0, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.147.0 (test)" } }) + "\\n", () => { initializedResponseSent = true; });
      continue;
    }
    if (value.method === "initialized") {
      if (!initializedResponseSent || value.params === undefined) process.exit(5);
      initialized = true;
      continue;
    }
    if (value.method === "account/read") {
      if (!initialized) process.exit(6);
      process.stdout.write(JSON.stringify({ id: 1, result: { account: null, requiresOpenaiAuth: true } }) + "\\n");
      continue;
    }
    if (value.method === "thread/start" || value.method === "thread/resume") {
      const threadId = value.method === "thread/resume" ? value.params?.threadId : "runtime_thread_01";
      if (value.id !== 2 || typeof threadId !== "string") process.exit(7);
      if (value.method === "thread/start" && (value.params?.approvalPolicy !== "never" || value.params?.sandbox !== "read-only")) process.exit(8);
      const result = {
        activePermissionProfile: null,
        approvalPolicy: "never",
        approvalsReviewer: "user",
        cwd: value.params?.cwd ?? process.cwd(),
        instructionSources: [],
        model: "gpt-5.6",
        modelProvider: "openai",
        multiAgentMode: "explicitRequestOnly",
        runtimeWorkspaceRoots: [value.params?.cwd ?? process.cwd()],
        sandbox: { type: "readOnly" },
        thread: {
          canAcceptDirectInput: true,
          cliVersion: "0.147.0",
          createdAt: 1,
          cwd: value.params?.cwd ?? process.cwd(),
          ephemeral: false,
          extra: null,
          historyMode: "legacy",
          id: threadId,
          modelProvider: "openai",
          preview: "",
          sessionId: "runtime_session_01",
          source: "appServer",
          status: { type: "idle" },
          turns: [],
          updatedAt: 1
        }
      };
      process.stdout.write(JSON.stringify({ id: 2, result }) + "\\n");
      continue;
    }
    if (value.method === "thread/name/set") {
      if (value.id !== 3 || typeof value.params?.name !== "string" || !value.params.name.startsWith("Maia session session_") || value.params?.threadId !== "runtime_thread_01") process.exit(9);
      const records = [{ id: 3, result: {} }];
      if (value.params.name.includes("session_handoff")) {
        const usage = { totalTokens: 12, inputTokens: 8, cachedInputTokens: 2, cacheWriteInputTokens: 0, outputTokens: 4, reasoningOutputTokens: 1 };
        records.push({ method: "thread/tokenUsage/updated", params: { threadId: "runtime_thread_01", turnId: "0198-turn", tokenUsage: { last: usage, total: usage, modelContextWindow: 128000 } } });
      }
      process.stdout.write(records.map((record) => JSON.stringify(record)).join("\\n") + "\\n");
      continue;
    }
    if (value.method === "turn/start") {
      if (value.id !== 4 || value.params?.threadId !== "runtime_thread_01" || value.params?.input?.[0]?.type !== "text" || value.params?.input?.[0]?.text_elements?.length !== 0) process.exit(10);
      const prompt = value.params.input[0].text;
      const running = { id: "0198-turn", items: [], itemsView: "full", status: "inProgress", error: null, startedAt: 1, completedAt: null, durationMs: null };
      const responseText = prompt === "oversized" ? "x".repeat(32769) : prompt === "exact-limit" ? "x".repeat(32768) : "Repository inspected.";
      const message = { type: "agentMessage", id: "item_01", text: responseText, phase: "final_answer", memoryCitation: null };
      const completed = { ...running, items: [message], status: "completed", completedAt: 2, durationMs: 1000 };
      if (prompt === "exit-before-close") {
        startDescendant("active-exit.json");
        process.stdout.write([JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_01", turn: running } }), JSON.stringify({ id: 4, result: { turn: running } })].join("\\n") + "\\n", () => process.exit(0));
        continue;
      }
      if (prompt.startsWith("cleanup-failure-")) {
        startDescendant("active-" + prompt + ".json");
        process.stdout.write([JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_01", turn: running } }), JSON.stringify({ id: 4, result: { turn: running } })].join("\\n") + "\\n", () => process.exit(0));
        continue;
      }
      if (prompt === "interrupt-tree") {
        startDescendant("active-interrupt.json");
        process.stdout.write([JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_01", turn: running } }), JSON.stringify({ id: 4, result: { turn: running } })].join("\\n") + "\\n");
        continue;
      }
      process.stdout.write(JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_01", turn: running } }) + "\\n");
      process.stdout.write(JSON.stringify({ id: 4, result: { turn: running } }) + "\\n");
      if (prompt === "approval") {
        process.stdout.write(JSON.stringify({ id: "approval_01", method: "item/permissions/requestApproval", params: { cwd: process.cwd(), environmentId: null, itemId: "item_approval", permissions: { fileSystem: null, network: { enabled: true } }, reason: "test", startedAtMs: 1, threadId: "runtime_thread_01", turnId: "0198-turn" } }) + "\\n");
        continue;
      }
      if (prompt === "rejected") {
        const failed = { ...running, status: "failed", completedAt: 2, durationMs: 1000 };
        process.stdout.write(JSON.stringify({ method: "turn/completed", params: { threadId: "runtime_thread_01", turn: failed } }) + "\\n");
        continue;
      }
      const usage = { totalTokens: 12, inputTokens: 8, cachedInputTokens: 2, cacheWriteInputTokens: 0, outputTokens: 4, reasoningOutputTokens: 1 };
      if (prompt !== "handoff") process.stdout.write(JSON.stringify({ method: "thread/tokenUsage/updated", params: { threadId: "runtime_thread_01", turnId: "0198-turn", tokenUsage: { last: usage, total: usage, modelContextWindow: 128000 } } }) + "\\n");
      process.stdout.write(JSON.stringify({ method: "turn/completed", params: { threadId: "runtime_thread_01", turn: completed } }) + "\\n");
      continue;
    }
    if (value.id === "approval_01") {
      if (value.result?.scope !== "turn" || Object.keys(value.result?.permissions ?? {}).length !== 0) process.exit(11);
      const failed = { id: "0198-turn", items: [], itemsView: "full", status: "failed", error: null, startedAt: 1, completedAt: 2, durationMs: 1000 };
      process.stdout.write(JSON.stringify({ method: "serverRequest/resolved", params: { requestId: "approval_01", threadId: "runtime_thread_01" } }) + "\\n");
      process.stdout.write(JSON.stringify({ method: "turn/completed", params: { threadId: "runtime_thread_01", turn: failed } }) + "\\n");
    }
  }
});
setInterval(() => undefined, 1000);
`;

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-session-")),
  );
  driverPath = join(directory, "driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

type ProcessTreeReceipt = {
  readonly descendantId: number;
  readonly processId: number;
};

const readProcessTreeReceipt = async (
  name: string,
): Promise<ProcessTreeReceipt> =>
  JSON.parse(
    await readFile(join(directory, name), "utf8"),
  ) as ProcessTreeReceipt;

const readProcessTreeReceiptIfPresent = async (
  name: string,
): Promise<ProcessTreeReceipt | undefined> => {
  try {
    return await readProcessTreeReceipt(name);
  } catch (error) {
    if (Predicate.isObject(error) && error.code === "ENOENT") return;
    throw error;
  }
};

const darwinProcessIsRunning = (processId: number): boolean => {
  const observation = spawnSync(
    "/bin/ps",
    ["-o", "state=", "-p", String(processId)],
    { encoding: "utf8", maxBuffer: 4096, timeout: 1000 },
  );
  if (observation.error !== undefined) throw observation.error;
  const state = observation.stdout.trim();
  if (observation.status === 1 && state === "") return false;
  if (observation.status !== 0 || state === "") {
    throw new Error("The process fixture returned malformed ps state.");
  }
  return !state.startsWith("Z");
};

const processIsRunning = async (processId: number): Promise<boolean> => {
  if (process.platform === "linux") {
    try {
      const status = await readFile(`/proc/${String(processId)}/stat`, "utf8");
      const stateOffset = status.lastIndexOf(") ") + 2;
      if (stateOffset < 2 || stateOffset >= status.length) {
        throw new Error("The process fixture returned malformed procfs state.");
      }
      return status[stateOffset] !== "Z";
    } catch (error) {
      if (Predicate.isObject(error) && error.code === "ENOENT") return false;
      throw error;
    }
  }
  if (process.platform === "darwin") return darwinProcessIsRunning(processId);
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return !(Predicate.isObject(error) && error.code === "ESRCH");
  }
};

const terminateFixtureGroup = (processId: number): void => {
  try {
    process.kill(-processId, "SIGKILL");
  } catch (error) {
    if (!(Predicate.isObject(error) && error.code === "ESRCH")) throw error;
  }
};

const terminateFixtureProcess = (processId: number): void => {
  try {
    process.kill(processId, "SIGKILL");
  } catch (error) {
    if (!(Predicate.isObject(error) && error.code === "ESRCH")) throw error;
  }
};

const makeTestScheduler = (options?: {
  readonly handleSupervisionFailure?: CodexSessionSupervisionFailureHandler;
  readonly killProcessGroup?: ProcessGroupKill;
}) =>
  makeCodexSessionScheduler({
    ...(options?.handleSupervisionFailure === undefined
      ? {}
      : { handleSupervisionFailure: options.handleSupervisionFailure }),
    manager: makeTestProcessResourceManager({
      ...(options?.killProcessGroup === undefined
        ? {}
        : { killProcessGroup: options.killProcessGroup }),
      reportUnknownCleanup: options?.killProcessGroup !== undefined,
    }).manager,
  });

const scheduleTest = (
  scheduler: CodexSessionScheduler,
  input: Omit<CodexSessionActivationInput, "commandId" | "workspaceId">,
) =>
  scheduler.schedule({
    ...input,
    commandId: `command_${input.sessionId}`,
    workspaceId: "workspace_test",
  });

const activate = (request: CodexSessionActivationRequest) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeTestScheduler();
        const started = yield* Deferred.make<CodexSessionBinding>();
        const failed = yield* Deferred.make<string>();
        yield* scheduleTest(scheduler, {
          command: {
            executable: process.execPath,
            prefixArguments: [driverPath],
            workingDirectory: directory,
          },
          maiaVersion: "0.0.0-test",
          onFailed: (reason) =>
            Deferred.succeed(failed, reason).pipe(Effect.asVoid),
          onStarted: (binding) =>
            Deferred.succeed(started, binding).pipe(Effect.asVoid),
          request,
          sessionId: "session_01",
          turns: {
            beforeDispatch: () => Effect.void,
            claimNext: () =>
              Effect.succeed(Option.getOrUndefined(Option.none())),
            onCompleted: () => Effect.void,
            onFailed: () => Effect.void,
            onInterrupted: () => Effect.void,
            onStarted: () => Effect.void,
          },
          workingDirectory: directory,
        });
        return yield* Deferred.await(started).pipe(Effect.timeout("3 seconds"));
      }),
    ),
  );

describe("Codex session scheduler", () => {
  it("treats wakeups as best-effort accelerators when no runtime is active", async () => {
    await expect(
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const scheduler = yield* makeTestScheduler();
            yield* scheduler.wake("session_not_active");
          }),
        ),
      ),
    ).resolves.toBeUndefined();
  });

  it("owns a persistent App Server after a strict thread-start handshake", async () => {
    await expect(activate({ kind: "start" })).resolves.toEqual({
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    });
  });

  it("resumes only the requested durable native thread", async () => {
    await expect(
      activate({
        kind: "resume",
        runtimeSessionId: "runtime_session_01",
        runtimeThreadId: "runtime_thread_resume",
      }),
    ).resolves.toEqual({
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_resume",
    });
  });

  it("executes a queued turn on the persistent App Server and persists callbacks in order", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const sessionStarted = yield* Deferred.make<CodexSessionBinding>();
          const turnCompleted = yield* Deferred.make<{
            readonly responseText: string;
            readonly totalTokens?: number;
          }>();
          let claimed = false;
          const transitions: string[] = [];
          yield* scheduleTest(scheduler, {
            command: {
              executable: process.execPath,
              prefixArguments: [driverPath],
              workingDirectory: directory,
            },
            maiaVersion: "0.0.0-test",
            onFailed: () => Effect.void,
            onStarted: (binding) =>
              Deferred.succeed(sessionStarted, binding).pipe(Effect.asVoid),
            request: { kind: "start" },
            sessionId: "session_turn_01",
            turns: {
              beforeDispatch: () =>
                Effect.sync(() => {
                  transitions.push("revalidated");
                }),
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return {
                    createdAt: "2026-08-10T08:00:00.000Z",
                    id: "turn_01",
                    input: { text: "Inspect the repository.", type: "text" },
                    revision: "2",
                    schemaVersion: 1,
                    sessionId: "session_turn_01",
                    sessionRevision: "5",
                    state: "dispatching",
                    updatedAt: "2026-08-10T08:00:01.000Z",
                  } as const;
                }),
              onCompleted: (completion) =>
                Effect.sync(() => {
                  transitions.push("completed");
                }).pipe(
                  Effect.andThen(
                    Deferred.succeed(turnCompleted, {
                      responseText: completion.responseText,
                      totalTokens: completion.tokenUsage?.totalTokens,
                    }),
                  ),
                  Effect.asVoid,
                ),
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () =>
                Effect.sync(() => {
                  transitions.push("started");
                }),
            },
            workingDirectory: directory,
          });
          yield* Deferred.await(sessionStarted).pipe(
            Effect.timeout("3 seconds"),
          );
          const completion = yield* Deferred.await(turnCompleted).pipe(
            Effect.timeout("3 seconds"),
          );
          return { completion, transitions };
        }),
      ),
    );

    expect(result).toEqual({
      completion: {
        responseText: "Repository inspected.",
        totalTokens: 12,
      },
      transitions: ["revalidated", "started", "completed"],
    });
  });

  it.skipIf(process.platform === "win32")(
    "fails an active turn and reaps inherited stdout when leader exit precedes close",
    async () => {
      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const scheduler = yield* makeTestScheduler();
            const sessionFailed = yield* Deferred.make<string>();
            const turnFailed = yield* Deferred.make<{
              readonly reason: string;
              readonly state: string;
            }>();
            let claimed = false;
            yield* scheduleTest(scheduler, {
              command: {
                executable: process.execPath,
                prefixArguments: [driverPath],
                testCleanupBarrier: true,
                workingDirectory: directory,
              },
              maiaVersion: "0.0.0-test",
              onFailed: (reason) =>
                Deferred.succeed(sessionFailed, reason).pipe(Effect.asVoid),
              onStarted: () => Effect.void,
              request: { kind: "start" },
              sessionId: "session_active_exit",
              turns: {
                beforeDispatch: () => Effect.void,
                claimNext: () =>
                  Effect.sync(() => {
                    if (claimed) return;
                    claimed = true;
                    return {
                      createdAt: "2026-08-10T08:00:00.000Z",
                      id: "turn_active_exit",
                      input: { text: "exit-before-close", type: "text" },
                      revision: "2",
                      schemaVersion: 1,
                      sessionId: "session_active_exit",
                      sessionRevision: "5",
                      state: "dispatching",
                      updatedAt: "2026-08-10T08:00:01.000Z",
                    } as const;
                  }),
                onCompleted: () => Effect.void,
                onFailed: (failure) =>
                  Deferred.succeed(turnFailed, failure).pipe(Effect.asVoid),
                onInterrupted: () => Effect.void,
                onStarted: () => Effect.void,
              },
              workingDirectory: directory,
            });
            return yield* Effect.all(
              [Deferred.await(turnFailed), Deferred.await(sessionFailed)],
              { concurrency: 2 },
            ).pipe(Effect.timeout("3 seconds"));
          }),
        ),
      );
      const receipt = await readProcessTreeReceipt("active-exit.json");

      expect(result).toEqual([
        {
          reason: "runtime_exited",
          state: "outcome-unknown",
          turnId: "turn_active_exit",
        },
        "runtime_exited",
      ]);
      await expect(processIsRunning(receipt.processId)).resolves.toBe(false);
      await expect(processIsRunning(receipt.descendantId)).resolves.toBe(false);
      await expect(
        readFile(
          join(directory, `codex-cleanup-${String(receipt.processId)}.barrier`),
          "utf8",
        ),
      ).resolves.toBe("acknowledged\n");
    },
  );

  it.each([
    ["no-op", (): void => undefined],
    [
      "throwing",
      (): void => {
        const error = new Error("injected group-kill failure") as Error & {
          code: string;
        };
        error.code = "EACCES";
        throw error;
      },
    ],
  ] as const)(
    "boundedly fails an active real turn and escalates a %s group kill",
    async (killKind, killImplementation) => {
      let groupProcessId = 0;
      const cleanupFailures: string[] = [];
      const killProcessGroup = vi.fn(
        (processGroupId: number, _signal: NodeJS.Signals) => {
          groupProcessId = Math.abs(processGroupId);
          killImplementation();
        },
      );
      const prompt = `cleanup-failure-${killKind}`;
      let receipt: ProcessTreeReceipt | undefined;

      try {
        const result = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const scheduler = yield* makeTestScheduler({
                killProcessGroup,
              });
              const cleanupEscalated = yield* Deferred.make<string>();
              const sessionFailed = yield* Deferred.make<string>();
              const turnFailed = yield* Deferred.make<{
                readonly reason: string;
                readonly state: string;
              }>();
              let claimed = false;
              yield* scheduleTest(scheduler, {
                command: {
                  executable: process.execPath,
                  handleCleanupFailure: (failure) =>
                    Effect.sync(() => {
                      cleanupFailures.push(failure.code);
                      terminateFixtureGroup(groupProcessId);
                    }).pipe(
                      Effect.andThen(
                        Deferred.succeed(cleanupEscalated, failure.code),
                      ),
                      Effect.asVoid,
                    ),
                  prefixArguments: [driverPath],
                  testCleanupBarrier: true,
                  workingDirectory: directory,
                },
                maiaVersion: "0.0.0-test",
                onFailed: (reason) =>
                  Deferred.succeed(sessionFailed, reason).pipe(Effect.asVoid),
                onStarted: () => Effect.void,
                request: { kind: "start" },
                sessionId: `session_active_cleanup_${killKind}`,
                turns: {
                  beforeDispatch: () => Effect.void,
                  claimNext: () =>
                    Effect.sync(() => {
                      if (claimed) return;
                      claimed = true;
                      return {
                        createdAt: "2026-08-10T08:00:00.000Z",
                        id: `turn_active_cleanup_${killKind}`,
                        input: { text: prompt, type: "text" },
                        revision: "2",
                        schemaVersion: 1,
                        sessionId: `session_active_cleanup_${killKind}`,
                        sessionRevision: "5",
                        state: "dispatching",
                        updatedAt: "2026-08-10T08:00:01.000Z",
                      } as const;
                    }),
                  onCompleted: () => Effect.void,
                  onFailed: (failure) =>
                    Deferred.succeed(turnFailed, failure).pipe(Effect.asVoid),
                  onInterrupted: () => Effect.void,
                  onStarted: () => Effect.void,
                },
                workingDirectory: directory,
              });
              return yield* Effect.all(
                [
                  Deferred.await(turnFailed),
                  Deferred.await(sessionFailed),
                  Deferred.await(cleanupEscalated),
                ],
                { concurrency: 3 },
              ).pipe(Effect.timeout("3 seconds"));
            }),
          ),
        );
        receipt = await readProcessTreeReceipt(`active-${prompt}.json`);

        expect(result).toEqual([
          {
            reason: "runtime_exited",
            state: "outcome-unknown",
            turnId: `turn_active_cleanup_${killKind}`,
          },
          "runtime_exited",
          "resource_cleanup_failed",
        ]);
        expect(killProcessGroup).toHaveBeenCalledTimes(1);
        expect(cleanupFailures).toEqual(["resource_cleanup_failed"]);
        await expect(
          readFile(
            join(
              directory,
              `codex-cleanup-${String(receipt.processId)}.barrier`,
            ),
            "utf8",
          ),
        ).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        receipt ??= await readProcessTreeReceiptIfPresent(
          `active-${prompt}.json`,
        );
        if (receipt !== undefined) {
          terminateFixtureProcess(receipt.descendantId);
          terminateFixtureProcess(receipt.processId);
        }
      }
    },
    10_000,
  );

  it.skipIf(process.platform === "win32")(
    "reaps an active leader and descendant before interrupted scope release",
    async () => {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const scheduler = yield* makeTestScheduler();
            const turnStarted = yield* Deferred.make<string>();
            let claimed = false;
            yield* scheduleTest(scheduler, {
              command: {
                executable: process.execPath,
                prefixArguments: [driverPath],
                testCleanupBarrier: true,
                workingDirectory: directory,
              },
              maiaVersion: "0.0.0-test",
              onFailed: () => Effect.void,
              onStarted: () => Effect.void,
              request: { kind: "start" },
              sessionId: "session_active_interrupt",
              turns: {
                beforeDispatch: () => Effect.void,
                claimNext: () =>
                  Effect.sync(() => {
                    if (claimed) return;
                    claimed = true;
                    return {
                      createdAt: "2026-08-10T08:00:00.000Z",
                      id: "turn_active_interrupt",
                      input: { text: "interrupt-tree", type: "text" },
                      revision: "2",
                      schemaVersion: 1,
                      sessionId: "session_active_interrupt",
                      sessionRevision: "5",
                      state: "dispatching",
                      updatedAt: "2026-08-10T08:00:01.000Z",
                    } as const;
                  }),
                onCompleted: () => Effect.void,
                onFailed: () => Effect.void,
                onInterrupted: () => Effect.void,
                onStarted: ({ runtimeTurnId }) =>
                  Deferred.succeed(turnStarted, runtimeTurnId).pipe(
                    Effect.asVoid,
                  ),
              },
              workingDirectory: directory,
            });
            yield* Deferred.await(turnStarted).pipe(
              Effect.timeout("3 seconds"),
            );
          }),
        ),
      );
      const receipt = await readProcessTreeReceipt("active-interrupt.json");

      await expect(processIsRunning(receipt.processId)).resolves.toBe(false);
      await expect(processIsRunning(receipt.descendantId)).resolves.toBe(false);
      await expect(
        readFile(
          join(directory, `codex-cleanup-${String(receipt.processId)}.barrier`),
          "utf8",
        ),
      ).resolves.toBe("acknowledged\n");
    },
  );

  it("delivers a notification emitted in the activation acknowledgement chunk to the next turn", async () => {
    const totalTokens = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const completed = yield* Deferred.make<number | undefined>();
          let claimed = false;
          yield* scheduleTest(scheduler, {
            command: {
              executable: process.execPath,
              prefixArguments: [driverPath],
              workingDirectory: directory,
            },
            maiaVersion: "0.0.0-test",
            onFailed: () => Effect.void,
            onStarted: () => Effect.void,
            request: { kind: "start" },
            sessionId: "session_handoff",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return {
                    createdAt: "2026-08-10T08:00:00.000Z",
                    id: "turn_handoff",
                    input: { text: "handoff", type: "text" },
                    revision: "2",
                    schemaVersion: 1,
                    sessionId: "session_handoff",
                    sessionRevision: "5",
                    state: "dispatching",
                    updatedAt: "2026-08-10T08:00:01.000Z",
                  } as const;
                }),
              onCompleted: (completion) =>
                Deferred.succeed(
                  completed,
                  completion.tokenUsage?.totalTokens,
                ).pipe(Effect.asVoid),
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: directory,
          });
          return yield* Deferred.await(completed).pipe(
            Effect.timeout("3 seconds"),
          );
        }),
      ),
    );

    expect(totalTokens).toBe(12);
  });

  it("accepts the exact public response-byte boundary", async () => {
    const responseText = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const completed = yield* Deferred.make<string>();
          let claimed = false;
          yield* scheduleTest(scheduler, {
            command: {
              executable: process.execPath,
              prefixArguments: [driverPath],
              workingDirectory: directory,
            },
            maiaVersion: "0.0.0-test",
            onFailed: () => Effect.void,
            onStarted: () => Effect.void,
            request: { kind: "start" },
            sessionId: "session_exact_limit",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return {
                    createdAt: "2026-08-10T08:00:00.000Z",
                    id: "turn_exact_limit",
                    input: { text: "exact-limit", type: "text" },
                    revision: "2",
                    schemaVersion: 1,
                    sessionId: "session_exact_limit",
                    sessionRevision: "5",
                    state: "dispatching",
                    updatedAt: "2026-08-10T08:00:01.000Z",
                  } as const;
                }),
              onCompleted: (completion) =>
                Deferred.succeed(completed, completion.responseText).pipe(
                  Effect.asVoid,
                ),
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: directory,
          });
          return yield* Deferred.await(completed).pipe(
            Effect.timeout("3 seconds"),
          );
        }),
      ),
    );

    expect(new TextEncoder().encode(responseText).byteLength).toBe(32 * 1024);
  });

  it("continues queued work after the runtime acknowledges a denied approval", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const approval = yield* Deferred.make<string>();
          const completed = yield* Deferred.make<string>();
          const prompts = ["approval", "Inspect the repository."] as const;
          let claimed = 0;
          yield* scheduleTest(scheduler, {
            command: {
              executable: process.execPath,
              prefixArguments: [driverPath],
              workingDirectory: directory,
            },
            maiaVersion: "0.0.0-test",
            onFailed: () => Effect.void,
            onStarted: () => Effect.void,
            request: { kind: "start" },
            sessionId: "session_approval_continuation",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  const prompt = prompts[claimed];
                  if (prompt === undefined) return;
                  claimed += 1;
                  return {
                    createdAt: "2026-08-10T08:00:00.000Z",
                    id: `turn_approval_${String(claimed)}`,
                    input: { text: prompt, type: "text" },
                    revision: "2",
                    schemaVersion: 1,
                    sessionId: "session_approval_continuation",
                    sessionRevision: String(4 + claimed),
                    state: "dispatching",
                    updatedAt: "2026-08-10T08:00:01.000Z",
                  } as const;
                }),
              onCompleted: (completion) =>
                Deferred.succeed(completed, completion.responseText).pipe(
                  Effect.asVoid,
                ),
              onFailed: (failure) =>
                failure.reason === "approval_required"
                  ? Deferred.succeed(approval, failure.reason).pipe(
                      Effect.asVoid,
                    )
                  : Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: directory,
          });
          return yield* Effect.all(
            [Deferred.await(approval), Deferred.await(completed)],
            { concurrency: 2 },
          ).pipe(Effect.timeout("3 seconds"));
        }),
      ),
    );

    expect(result).toEqual(["approval_required", "Repository inspected."]);
  });

  it.each([
    {
      prompt: "oversized",
      reason: "output_limit_exceeded" as const,
      state: "outcome-unknown" as const,
    },
    {
      prompt: "approval",
      reason: "approval_required" as const,
      state: "failed" as const,
    },
    {
      prompt: "rejected",
      reason: "turn_rejected" as const,
      state: "failed" as const,
    },
  ])(
    "persists the $reason terminal outcome only after the runtime boundary resolves",
    async ({ prompt, reason, state }) => {
      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const scheduler = yield* makeTestScheduler();
            const failed = yield* Deferred.make<{
              readonly reason: typeof reason;
              readonly state: typeof state;
            }>();
            let claimed = false;
            let completed = false;
            yield* scheduleTest(scheduler, {
              command: {
                executable: process.execPath,
                prefixArguments: [driverPath],
                workingDirectory: directory,
              },
              maiaVersion: "0.0.0-test",
              onFailed: () => Effect.void,
              onStarted: () => Effect.void,
              request: { kind: "start" },
              sessionId: `session_${prompt}`,
              turns: {
                beforeDispatch: () => Effect.void,
                claimNext: () =>
                  Effect.sync(() => {
                    if (claimed) return;
                    claimed = true;
                    return {
                      createdAt: "2026-08-10T08:00:00.000Z",
                      id: `turn_${prompt}`,
                      input: { text: prompt, type: "text" },
                      revision: "2",
                      schemaVersion: 1,
                      sessionId: `session_${prompt}`,
                      sessionRevision: "5",
                      state: "dispatching",
                      updatedAt: "2026-08-10T08:00:01.000Z",
                    } as const;
                  }),
                onCompleted: () =>
                  Effect.sync(() => {
                    completed = true;
                  }),
                onFailed: (failure) =>
                  Deferred.succeed(failed, {
                    reason: failure.reason as typeof reason,
                    state: failure.state,
                  }).pipe(Effect.asVoid),
                onInterrupted: () => Effect.void,
                onStarted: () => Effect.void,
              },
              workingDirectory: directory,
            });
            const failure = yield* Deferred.await(failed).pipe(
              Effect.timeout("3 seconds"),
            );
            return { completed, failure };
          }),
        ),
      );

      expect(result).toEqual({ completed: false, failure: { reason, state } });
    },
  );

  it("observes managed activation failures instead of losing them in FiberSet", async () => {
    const failure = makeNodeRuntimeError(
      "storage_failed",
      "The activation binding could not be persisted.",
    );
    await expect(
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const supervised = yield* Deferred.make<typeof failure>();
            const scheduler = yield* makeTestScheduler({
              handleSupervisionFailure: (value) =>
                Deferred.succeed(supervised, value).pipe(Effect.asVoid),
            });
            yield* scheduleTest(scheduler, {
              command: {
                executable: process.execPath,
                prefixArguments: [driverPath],
                workingDirectory: directory,
              },
              maiaVersion: "0.0.0-test",
              onFailed: () => Effect.void,
              onStarted: () => Effect.fail(failure),
              request: { kind: "start" },
              sessionId: "session_supervision_failure",
              turns: {
                beforeDispatch: () => Effect.void,
                claimNext: () =>
                  Effect.succeed(Option.getOrUndefined(Option.none())),
                onCompleted: () => Effect.void,
                onFailed: () => Effect.void,
                onInterrupted: () => Effect.void,
                onStarted: () => Effect.void,
              },
              workingDirectory: directory,
            });
            return yield* Deferred.await(supervised).pipe(
              Effect.timeout("3 seconds"),
            );
          }),
        ),
      ),
    ).resolves.toBe(failure);
  });

  it("treats a recoverable launch transport failure as activation failure", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const failed = yield* Deferred.make<string>();
          const supervised = yield* Deferred.make<unknown>();
          const scheduler = yield* makeCodexSessionScheduler({
            handleSupervisionFailure: (value) =>
              Deferred.succeed(supervised, value).pipe(Effect.asVoid),
            manager: makeTestProcessResourceManager({
              admitRequest: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "transport_failed",
                    "The test process target is not admitted.",
                  ),
                ),
            }).manager,
          });
          yield* scheduleTest(scheduler, {
            command: {
              executable: process.execPath,
              prefixArguments: [driverPath],
              workingDirectory: directory,
            },
            maiaVersion: "0.0.0-test",
            onFailed: (reason) =>
              Deferred.succeed(failed, reason).pipe(Effect.asVoid),
            onStarted: () => Effect.void,
            request: { kind: "start" },
            sessionId: "session_recoverable_transport",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.succeed(Option.getOrUndefined(Option.none())),
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: directory,
          });
          const outcome = yield* Deferred.await(failed).pipe(
            Effect.timeout("3 seconds"),
          );
          const escalated = yield* Effect.result(
            Deferred.await(supervised).pipe(Effect.timeout("50 millis")),
          );
          return { escalated: escalated._tag, outcome };
        }),
      ),
    );
    expect(result).toEqual({
      escalated: "Failure",
      outcome: "activation_failed",
    });
  });
});
