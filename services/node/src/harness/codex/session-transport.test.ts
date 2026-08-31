import { type ChildProcess, spawnSync } from "node:child_process";
import { watch } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";

import { Cause, Deferred, Effect, Fiber, Predicate } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  ManagedOrdinaryProcess,
  ManagedProcessExit,
} from "../../runtime/process/resource/contract.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/testing.js";

import { codexInitializeRequest } from "./protocol.js";
import {
  activateCodexSession,
  awaitCodexSessionExit,
  decodeSessionProtocol,
} from "./session-transport.js";
import {
  acquireCodexAppServerProcess,
  CodexJsonLineTransport,
  type CodexOwnedProcess,
  CodexProbeFailure,
  ProcessObserver,
} from "./transport.js";

const nullValue = JSON.parse("null") as null;

const DRIVER_SOURCE = `
import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const scenario = process.argv[2];
const writeJson = (value) => {
  process.stdout.write(JSON.stringify(value) + "\\n");
};
const writeAndExit = (value) => {
  process.stdout.write(value, () => process.exit(0));
};
const startDescendant = (receiptPrefix) => {
  const descendant = spawn(process.execPath, ["--eval", "setInterval(() => undefined, 1000)"], { stdio: ["ignore", process.stdout, "ignore"] });
  const receiptPath = join(process.cwd(), receiptPrefix + "-" + String(process.pid) + ".json");
  const preparedPath = receiptPath + ".prepared";
  writeFileSync(preparedPath, JSON.stringify({ descendantId: descendant.pid, processId: process.pid }), { encoding: "utf8", flag: "wx", mode: 0o600 });
  renameSync(preparedPath, receiptPath);
};

if (scenario === "termination-boundary") {
  process.stdin.once("data", () => {
    startDescendant("termination");
  });
} else if (scenario === "idle-exit-before-close" || scenario === "cleanup-failure-before-close") {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const value = JSON.parse(line);
      if (value.method === "initialize") {
        writeJson({ id: 0, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.147.0 (test)" } });
      } else if (value.method === "account/read") {
        writeJson({ id: 1, result: { account: null, requiresOpenaiAuth: true } });
      } else if (value.method === "thread/start") {
        writeJson({ id: 2, result: {
          activePermissionProfile: null,
          approvalPolicy: "never",
          approvalsReviewer: "user",
          cwd: process.cwd(),
          instructionSources: [],
          model: "gpt-5.6",
          modelProvider: "openai",
          multiAgentMode: "explicitRequestOnly",
          runtimeWorkspaceRoots: [process.cwd()],
          sandbox: { type: "readOnly" },
          thread: { canAcceptDirectInput: true, cliVersion: "0.147.0", createdAt: 1, cwd: process.cwd(), ephemeral: false, extra: null, historyMode: "legacy", id: "runtime_thread_01", modelProvider: "openai", preview: "", sessionId: "runtime_session_01", source: "appServer", status: { type: "idle" }, turns: [], updatedAt: 1 }
        } });
      } else if (value.method === "thread/name/set") {
        if (scenario === "idle-exit-before-close") {
          process.stdout.write(JSON.stringify({ id: 3, result: {} }) + "\\n", () => {
            startDescendant("idle-exit");
            process.exit(0);
          });
        } else writeJson({ id: 3, result: {} });
      } else if (value.method === "maia/test/exit") {
        startDescendant("cleanup-failure");
        process.exit(0);
      }
    }
  });
} else process.stdin.once("data", () => {
  switch (scenario) {
    case "clean-eof":
      process.exit(0);
      break;
    case "incomplete-utf8-eof":
      writeAndExit(Buffer.from([0xc3]));
      break;
    case "malformed-final-record-eof":
      writeAndExit("untrusted-final-private-token{");
      break;
    case "malformed-utf8":
      process.stdout.write(Buffer.from([0xc3, 0x28, 0x0a]));
      break;
    case "malformed-json":
      process.stdout.write("untrusted-json-private-token{\\n");
      break;
    case "malformed-schema":
      writeJson({
        id: 0,
        result: {
          codexHome: "/tmp/codex",
          platformFamily: "unix",
          platformOs: "linux",
          unexpected: "untrusted-schema-private-token",
          userAgent: "maia_node/0.147.0",
        },
      });
      break;
    case "malformed-semantics":
      writeJson({
        id: 0,
        result: {
          codexHome: "/tmp/codex",
          platformFamily: "unix",
          platformOs: "linux",
          userAgent: "untrusted-semantic-private-token",
        },
      });
      break;
    case "out-of-order-protocol":
      writeJson({
        id: 3,
        result: { value: "untrusted-protocol-private-token" },
      });
      break;
    case "unterminated-json-eof":
      writeAndExit(JSON.stringify({
        id: 0,
        result: {
          codexHome: "/tmp/codex",
          platformFamily: "unix",
          platformOs: "linux",
          userAgent: "maia_node/0.147.0",
        },
      }));
      break;
    default:
      throw new Error("Unknown test scenario");
  }
});
setInterval(() => undefined, 1000);
`;

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-session-transport-")),
  );
  driverPath = join(directory, "driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

type TestScenario =
  | "clean-eof"
  | "incomplete-utf8-eof"
  | "malformed-final-record-eof"
  | "malformed-json"
  | "malformed-schema"
  | "malformed-semantics"
  | "malformed-utf8"
  | "out-of-order-protocol"
  | "unterminated-json-eof";

const awaitTerminationReceipt = (
  path: string,
): Effect.Effect<{
  readonly descendantId: number;
  readonly processId: number;
}> =>
  Effect.callback((resume) => {
    let settled = false;
    const complete = (contents: string): void => {
      if (settled) return;
      settled = true;
      watcher.close();
      resume(
        Effect.sync(
          () =>
            JSON.parse(contents) as {
              readonly descendantId: number;
              readonly processId: number;
            },
        ),
      );
    };
    const attempt = (): void => {
      void readFile(path, "utf8").then(complete, (error: unknown) => {
        if (Predicate.isObject(error) && error.code === "ENOENT") return;
        if (settled) return;
        settled = true;
        watcher.close();
        resume(Effect.die(error));
      });
    };
    const watcher = watch(directory, (_event, filename) => {
      if (filename === basename(path)) attempt();
    });
    attempt();
    return Effect.sync(() => {
      settled = true;
      watcher.close();
    });
  });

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
      if (
        Predicate.isObject(error) &&
        (error.code === "ENOENT" || error.code === "ESRCH")
      ) {
        return false;
      }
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

type FakeOwnedProcess = {
  readonly child: ChildProcess;
  readonly dispose: () => void;
  readonly owned: CodexOwnedProcess;
  readonly terminate: ReturnType<typeof vi.fn>;
  readonly written: string[];
};

const makeFakeOwnedProcess = (): FakeOwnedProcess => {
  const written: string[] = [];
  const child = Object.assign(new PassThrough(), {
    exitCode: undefined,
    signalCode: undefined,
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  }) as unknown as ChildProcess;
  const transport = new CodexJsonLineTransport((bytes) => {
    written.push(Buffer.from(bytes).toString("utf8"));
    child.stdin?.write(bytes);
    return true;
  });
  const exit = Deferred.makeUnsafe<ManagedProcessExit>();
  child.once("close", (code, signal) => {
    Deferred.doneUnsafe(
      exit,
      Effect.succeed({ code, signal, state: "exited" }),
    );
    transport.acceptRuntimeExit();
  });
  const terminate = vi.fn(() =>
    Effect.succeed({
      proof: "cooperative_group_complete" as const,
      state: "clean" as const,
    }),
  );
  const owned = {
    handleCleanupFailure: () => Effect.void,
    process: {
      exit: Deferred.await(exit),
      terminate: terminate(),
      treeId: "fake-codex",
    } as unknown as ManagedOrdinaryProcess,
    transport,
    writeCleanupBarrier: () => Effect.void,
  } satisfies CodexOwnedProcess;
  return {
    child,
    dispose: () => {
      transport.release();
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
    },
    owned,
    terminate,
    written,
  };
};

const initializeResponse = {
  id: 0,
  result: {
    codexHome: "/private/codex",
    platformFamily: "unix",
    platformOs: "macos",
    userAgent: "maia_node/0.147.0 (test)",
  },
};

const threadResponse = {
  id: 2,
  result: {
    activePermissionProfile: nullValue,
    approvalPolicy: "never",
    approvalsReviewer: "user",
    cwd: "/workspace/project",
    instructionSources: [],
    model: "gpt-5.6",
    modelProvider: "openai",
    multiAgentMode: "explicitRequestOnly",
    runtimeWorkspaceRoots: ["/workspace/project"],
    sandbox: { type: "readOnly" },
    thread: {
      agentNickname: nullValue,
      agentRole: nullValue,
      canAcceptDirectInput: true,
      cliVersion: "0.147.0",
      createdAt: 1,
      cwd: "/workspace/project",
      ephemeral: false,
      extra: nullValue,
      historyMode: "legacy",
      id: "runtime_thread_01",
      modelProvider: "openai",
      name: nullValue,
      preview: "",
      sessionId: "runtime_session_01",
      source: "appServer",
      status: { type: "idle" },
      turns: [],
      updatedAt: 1,
    },
  },
};

const emitStdoutRecord = (
  transport: CodexJsonLineTransport,
  value: unknown,
): void => {
  transport.acceptStdout(Buffer.from(`${JSON.stringify(value)}\n`, "utf8"));
};

const activation = (owned: Parameters<typeof activateCodexSession>[0]) =>
  activateCodexSession(owned, {
    maiaVersion: "0.0.0-test",
    request: { kind: "start" },
    sessionId: "session_transport_01",
    workingDirectory: directory,
  });

const runProtocolFailure = (scenario: TestScenario) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const manager = makeTestProcessResourceManager().manager;
        const owned = yield* acquireCodexAppServerProcess(
          manager,
          {
            executable: process.execPath,
            handleCleanupFailure: () => Effect.void,
            prefixArguments: [driverPath, scenario],
            workingDirectory: directory,
          },
          { commandId: `command_${scenario}`, kind: "codex-probe" },
        );
        const result = yield* Effect.result(activation(owned));
        return { result };
      }),
    ),
  );

describe("Codex session activation transport", () => {
  it.each([
    new SyntaxError("programmer syntax defect"),
    new TypeError("programmer type defect"),
  ])("does not classify the programmer defect %s", (defect) => {
    expect(() =>
      decodeSessionProtocol(() => {
        throw defect;
      }),
    ).toThrow(defect);
  });

  it.each([
    ["fatal UTF-8", "malformed-utf8", "untrusted-utf8-private-token"],
    ["incomplete UTF-8 at EOF", "incomplete-utf8-eof", "private-token"],
    ["JSON", "malformed-json", "untrusted-json-private-token"],
    [
      "a malformed final record at EOF",
      "malformed-final-record-eof",
      "untrusted-final-private-token",
    ],
    ["schema", "malformed-schema", "untrusted-schema-private-token"],
    [
      "App Server semantics",
      "malformed-semantics",
      "untrusted-semantic-private-token",
    ],
    [
      "protocol ordering",
      "out-of-order-protocol",
      "untrusted-protocol-private-token",
    ],
    ["unterminated JSON at EOF", "unterminated-json-eof", "private-token"],
  ] as const)(
    "classifies malformed %s output as a typed protocol failure",
    async (_kind, scenario, privateInput) => {
      const finish = vi.spyOn(ProcessObserver.prototype, "finish");

      try {
        const observation = await runProtocolFailure(scenario);

        expect(observation.result).toMatchObject({
          _tag: "Failure",
          failure: { reason: "protocol_invalid" },
        });
        if (observation.result._tag === "Failure") {
          expect(observation.result.failure).toBeInstanceOf(CodexProbeFailure);
        }
        expect(JSON.stringify(observation.result)).not.toContain(privateInput);
        expect(finish).toHaveBeenCalledTimes(1);
      } finally {
        finish.mockRestore();
      }
    },
  );

  it("retains handshake_failed for a clean empty EOF", async () => {
    const observation = await runProtocolFailure("clean-eof");

    expect(observation.result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "handshake_failed" },
    });
  });

  it("hands post-activation records to the next route without a second stdout reader", async () => {
    const fake = makeFakeOwnedProcess();

    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(activation(fake.owned));
          yield* Effect.yieldNow;

          emitStdoutRecord(fake.owned.transport, initializeResponse);
          emitStdoutRecord(fake.owned.transport, {
            id: 1,
            result: { account: nullValue, requiresOpenaiAuth: true },
          });
          emitStdoutRecord(fake.owned.transport, threadResponse);
          emitStdoutRecord(fake.owned.transport, { id: 3, result: {} });
          const binding = yield* Fiber.join(fiber);

          emitStdoutRecord(fake.owned.transport, {
            method: "turn/started",
            params: { private: "untrusted-turn-private-token" },
          });
          const turnTraffic: unknown[] = [];
          const turnRoute = fake.owned.transport.register({
            maximumBytes: 1024,
            maximumChunks: 8,
            maximumRecords: 8,
            onFailure: vi.fn(),
            onRecord: (value) => {
              turnTraffic.push(value);
              return "consume";
            },
            outputFailureReason: "protocol_invalid",
          });
          turnRoute.release();

          fake.child.emit("close", 1);
          yield* awaitCodexSessionExit(fake.owned);

          return { binding, turnTraffic };
        }),
      );

      expect(result.binding).toEqual({
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_01",
        runtimeThreadId: "runtime_thread_01",
      });
      expect(result.turnTraffic).toHaveLength(1);
      expect(JSON.stringify(result.turnTraffic[0])).toContain(
        "untrusted-turn-private-token",
      );
    } finally {
      fake.dispose();
    }
  });

  it("runs the callback canceler through managed process termination", async () => {
    const fake = makeFakeOwnedProcess();

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(activation(fake.owned));
          yield* Effect.yieldNow;
          yield* Fiber.interrupt(fiber);
        }),
      );

      expect(fake.terminate).toHaveBeenCalledTimes(1);
    } finally {
      fake.dispose();
    }
  });

  it.skipIf(process.platform === "win32")(
    "waits for managed tree cleanup on interruption",
    async () => {
      const observation = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const manager = makeTestProcessResourceManager();
            const owned = yield* acquireCodexAppServerProcess(
              manager.manager,
              {
                executable: process.execPath,
                prefixArguments: [driverPath, "termination-boundary"],
                workingDirectory: directory,
              },
              {
                commandId: "command_termination_boundary",
                kind: "codex-probe",
              },
            );
            const fiber = yield* Effect.forkChild(activation(owned));
            const processId = Number(owned.process.treeId);
            if (!Number.isSafeInteger(processId)) {
              return yield* Effect.die(
                new Error("The termination fixture did not expose a PID."),
              );
            }
            const receipt = yield* awaitTerminationReceipt(
              join(directory, `termination-${String(processId)}.json`),
            ).pipe(Effect.timeout("3 seconds"));
            yield* Fiber.interrupt(fiber);
            return {
              descendantStillRunning: yield* Effect.promise(() =>
                processIsRunning(receipt.descendantId),
              ),
              leaderStillRunning: yield* Effect.promise(() =>
                processIsRunning(receipt.processId),
              ),
            };
          }),
        ),
      );

      expect(observation).toEqual({
        descendantStillRunning: false,
        leaderStillRunning: false,
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "terminates an idle descendant tree when leader exit precedes close",
    async () => {
      let processId = 0;
      const observation = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const manager = makeTestProcessResourceManager();
            const owned = yield* acquireCodexAppServerProcess(
              manager.manager,
              {
                executable: process.execPath,
                prefixArguments: [driverPath, "idle-exit-before-close"],
                testCleanupBarrier: true,
                workingDirectory: directory,
              },
              {
                commandId: "command_idle_exit",
                kind: "codex-probe",
              },
            );
            processId = Number(owned.process.treeId);
            const receiptFiber = yield* Effect.forkChild(
              awaitTerminationReceipt(
                join(directory, `idle-exit-${String(processId)}.json`),
              ).pipe(Effect.timeout("3 seconds")),
            );
            const binding = yield* activation(owned);
            const receipt = yield* Fiber.join(receiptFiber);
            const failure = yield* Effect.result(owned.transport.failure());
            yield* awaitCodexSessionExit(owned);
            return { binding, failure, receipt };
          }),
        ),
      );

      expect(observation.binding).toMatchObject({
        runtimeSessionId: "runtime_session_01",
        runtimeThreadId: "runtime_thread_01",
      });
      expect(observation.failure).toMatchObject({
        _tag: "Failure",
        failure: { reason: "runtime_exited" },
      });
      await expect(
        processIsRunning(observation.receipt.processId),
      ).resolves.toBe(false);
      await expect(
        processIsRunning(observation.receipt.descendantId),
      ).resolves.toBe(false);
      await expect(
        readFile(
          join(directory, `codex-cleanup-${String(processId)}.barrier`),
          "utf8",
        ),
      ).resolves.toBe("acknowledged\n");
    },
  );

  it.each([
    ["Error", () => new Error("internal session parser defect")],
    ["SyntaxError", () => new SyntaxError("programmer syntax defect")],
    ["TypeError", () => new TypeError("programmer type defect")],
  ] as const)(
    "preserves an injected programmer %s as an Effect defect",
    async (_kind, makeDefect) => {
      const defect = makeDefect();
      const fake = makeFakeOwnedProcess();
      const finish = vi
        .spyOn(ProcessObserver.prototype, "finish")
        .mockImplementationOnce(() => {
          throw defect;
        });

      try {
        const exit = await Effect.runPromise(
          Effect.gen(function* () {
            const fiber = yield* Effect.forkChild(activation(fake.owned));
            yield* Effect.yieldNow;
            emitStdoutRecord(fake.owned.transport, initializeResponse);
            emitStdoutRecord(fake.owned.transport, {
              id: 1,
              result: { account: nullValue, requiresOpenaiAuth: true },
            });
            emitStdoutRecord(fake.owned.transport, threadResponse);
            emitStdoutRecord(fake.owned.transport, { id: 3, result: {} });
            return yield* Effect.exit(Fiber.join(fiber));
          }),
        );

        expect(exit._tag).toBe("Failure");
        if (exit._tag === "Failure") {
          expect(Cause.hasDies(exit.cause)).toBe(true);
          expect(Cause.findDefect(exit.cause)).toMatchObject({
            _tag: "Success",
            success: defect,
          });
        }
        expect(finish).toHaveBeenCalledTimes(2);
      } finally {
        finish.mockRestore();
        fake.dispose();
      }
    },
  );

  it("resumes with excludeTurns and rejects a 64 KiB turns payload", async () => {
    const resumeRequest = {
      kind: "resume" as const,
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    };
    const resumeFake = makeFakeOwnedProcess();
    try {
      const binding = await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            activateCodexSession(resumeFake.owned, {
              maiaVersion: "0.0.0-test",
              request: resumeRequest,
              sessionId: "session_transport_resume_01",
              workingDirectory: directory,
            }),
          );
          yield* Effect.yieldNow;
          emitStdoutRecord(resumeFake.owned.transport, initializeResponse);
          emitStdoutRecord(resumeFake.owned.transport, {
            id: 1,
            result: { account: nullValue, requiresOpenaiAuth: true },
          });
          emitStdoutRecord(resumeFake.owned.transport, threadResponse);
          return yield* Fiber.join(fiber);
        }),
      );
      const writtenRecords = resumeFake.written.flatMap((chunk) =>
        chunk
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line) as { readonly method?: string }),
      );
      const sessionInitialize = writtenRecords.find(
        (value) => value.method === "initialize",
      );
      const probeInitialize = JSON.parse(
        codexInitializeRequest("0.0.0-test"),
      ) as { readonly method?: string };
      expect(sessionInitialize).toEqual({
        id: 0,
        method: "initialize",
        params: {
          capabilities: {
            experimentalApi: true,
          },
          clientInfo: {
            name: "maia_node",
            title: "Maia Node",
            version: "0.0.0-test",
          },
        },
      });
      expect(probeInitialize).toEqual({
        id: 0,
        method: "initialize",
        params: {
          clientInfo: {
            name: "maia_node",
            title: "Maia Node",
            version: "0.0.0-test",
          },
        },
      });
      expect(probeInitialize).not.toEqual(sessionInitialize);
      const resumeRecord = writtenRecords.find(
        (value) => value.method === "thread/resume",
      );
      expect(resumeRecord).toEqual({
        id: 2,
        method: "thread/resume",
        params: {
          excludeTurns: true,
          threadId: "runtime_thread_01",
        },
      });
      expect(binding).toEqual({
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_01",
        runtimeThreadId: "runtime_thread_01",
      });
    } finally {
      resumeFake.dispose();
    }

    const overflowFake = makeFakeOwnedProcess();
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(activation(overflowFake.owned));
          yield* Effect.yieldNow;
          emitStdoutRecord(overflowFake.owned.transport, initializeResponse);
          emitStdoutRecord(overflowFake.owned.transport, {
            id: 1,
            result: { account: nullValue, requiresOpenaiAuth: true },
          });
          emitStdoutRecord(overflowFake.owned.transport, {
            ...threadResponse,
            result: {
              ...threadResponse.result,
              thread: {
                ...threadResponse.result.thread,
                turns: Array.from({ length: 8 }, () => ({
                  pad: "x".repeat(9 * 1024),
                })),
              },
            },
          });
          return yield* Effect.result(Fiber.join(fiber));
        }),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { reason: "protocol_invalid" },
      });
    } finally {
      overflowFake.dispose();
    }
  });
});
