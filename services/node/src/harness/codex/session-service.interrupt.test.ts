import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Deferred, Effect, Fiber, Predicate } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/testing.js";

import {
  type CodexSessionActivationInput,
  type CodexSessionScheduler,
  makeCodexSessionScheduler,
} from "./session-service.js";

const DRIVER_SOURCE = `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const writesPath = join(process.cwd(), "codex-writes.jsonl");
const recordWrite = (value) => {
  appendFileSync(writesPath, JSON.stringify(value) + "\\n", { encoding: "utf8" });
};
const running = { id: "0198-turn", items: [], itemsView: "full", status: "inProgress", error: null, startedAt: 1, completedAt: null, durationMs: null };
let buffer = "";
let completed = false;
let heldPrompt = "";
let initialized = false;
let initializedResponseSent = false;
const emitCompleted = (status) => {
  if (completed) return;
  completed = true;
  const turn = { ...running, items: [], status, completedAt: 2, durationMs: 1000 };
  process.stdout.write(JSON.stringify({ method: "turn/completed", params: { threadId: "runtime_thread_01", turn } }) + "\\n");
};
const maybeCompleteFromBarrier = () => {
  if (completed || heldPrompt.length === 0) return;
  const interrupted = join(process.cwd(), "interrupt-complete.barrier");
  const completedPath = join(process.cwd(), "complete-turn.barrier");
  if (existsSync(interrupted)) {
    emitCompleted("interrupted");
    return;
  }
  if (existsSync(completedPath)) emitCompleted("completed");
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const value = JSON.parse(line);
    recordWrite(value);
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
      process.stdout.write(JSON.stringify({ id: 3, result: {} }) + "\\n");
      continue;
    }
    if (value.method === "turn/start") {
      if (value.id !== 4 || value.params?.threadId !== "runtime_thread_01" || value.params?.input?.[0]?.type !== "text") process.exit(10);
      heldPrompt = value.params.input[0].text;
      process.stdout.write(JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_01", turn: running } }) + "\\n");
      process.stdout.write(JSON.stringify({ id: 4, result: { turn: running } }) + "\\n");
      if (heldPrompt === "complete-now") emitCompleted("completed");
      continue;
    }
    if (value.method === "turn/interrupt") {
      if (value.id !== 5 || value.params?.threadId !== "runtime_thread_01" || value.params?.turnId !== "0198-turn") process.exit(11);
      if (heldPrompt === "hostile-interrupt") {
        process.stdout.write(JSON.stringify({ id: 5, result: heldPrompt, unexpected: { actual: "/Users/secret/home", pad: "PAD_SECRET" } }) + "\\n");
        continue;
      }
      if (heldPrompt === "slow-interrupt") continue;
      process.stdout.write(JSON.stringify({ extra: true, id: 5, result: { unexpected: true } }) + "\\n");
    }
  }
});
setInterval(maybeCompleteFromBarrier, 20);
setInterval(() => undefined, 1000);
`;

const WRITE_LOG = "codex-writes.jsonl";
const runtimeTurnId = "0198-turn";

let sharedDirectory = "";
let driverPath = "";

beforeAll(async () => {
  sharedDirectory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-interrupt-")),
  );
  driverPath = join(sharedDirectory, "driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await rm(sharedDirectory, { force: true, recursive: true });
});

const makeWorkspace = async (suffix: string): Promise<string> => {
  const created = await mkdtemp(join(sharedDirectory, `${suffix}-`));
  return realpath(created);
};

const makeTestScheduler = () =>
  makeCodexSessionScheduler({
    manager: makeTestProcessResourceManager().manager,
  });

const scheduleTest = (
  scheduler: CodexSessionScheduler,
  input: Omit<CodexSessionActivationInput, "commandId" | "workspaceId">,
) =>
  scheduler.schedule({
    ...input,
    commandId: `command_${input.sessionId}`,
    workspaceId: "workspace_interrupt",
  });

const readWriteLog = async (directory: string): Promise<unknown[]> => {
  try {
    const encoded = await readFile(join(directory, WRITE_LOG), "utf8");
    return encoded
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as unknown);
  } catch (error) {
    if (Predicate.isObject(error) && error.code === "ENOENT") return [];
    throw error;
  }
};

const interruptRecords = (writes: readonly unknown[]): unknown[] =>
  writes.filter(
    (record) =>
      Predicate.isObject(record) && record.method === "turn/interrupt",
  );

const waitForWrites = async (
  directory: string,
  predicate: (writes: readonly unknown[]) => boolean,
  deadline = Date.now() + 3000,
): Promise<unknown[]> => {
  const writes = await readWriteLog(directory);
  if (predicate(writes)) return writes;
  if (Date.now() >= deadline) {
    throw new Error("Timed out waiting for Codex interrupt fixture writes.");
  }
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  return waitForWrites(directory, predicate, deadline);
};

const queuedTurn = (sessionId: string, prompt: string) =>
  ({
    createdAt: "2026-08-10T08:00:00.000Z",
    id: `turn_${sessionId}`,
    input: { text: prompt, type: "text" },
    revision: "2",
    schemaVersion: 1,
    sessionId,
    sessionRevision: "5",
    state: "dispatching",
    updatedAt: "2026-08-10T08:00:01.000Z",
  }) as const;

type InterruptHarness = {
  readonly directory: string;
  readonly interrupted: Deferred.Deferred<string>;
  readonly scheduler: CodexSessionScheduler;
  readonly started: Deferred.Deferred<string>;
};

const scheduleHeldTurn = (
  harness: InterruptHarness,
  input: {
    readonly prompt: string;
    readonly sessionId: string;
  },
) => {
  let claimed = false;
  return scheduleTest(harness.scheduler, {
    command: {
      executable: process.execPath,
      prefixArguments: [driverPath],
      workingDirectory: harness.directory,
    },
    maiaVersion: "0.0.0-test",
    onFailed: () => Effect.void,
    onStarted: () => Effect.void,
    request: { kind: "start" },
    sessionId: input.sessionId,
    turns: {
      beforeDispatch: () => Effect.void,
      claimNext: () =>
        Effect.sync(() => {
          if (claimed) return;
          claimed = true;
          return queuedTurn(input.sessionId, input.prompt);
        }),
      onCompleted: () => Effect.void,
      onFailed: () => Effect.void,
      onInterrupted: (turnId) =>
        Deferred.succeed(harness.interrupted, turnId).pipe(Effect.asVoid),
      onStarted: ({ runtimeTurnId: startedRuntimeTurnId }) =>
        Deferred.succeed(harness.started, startedRuntimeTurnId).pipe(
          Effect.asVoid,
        ),
    },
    workingDirectory: harness.directory,
  });
};

const expectUnavailable = (error: unknown) => {
  expect(error).toMatchObject({
    code: "resource_not_found",
    message: "The live Codex turn is not available.",
  });
  expect(JSON.stringify(error)).not.toContain("0198-turn");
  expect(JSON.stringify(error)).not.toContain("/Users");
};

describe("Codex session interruptRunningTurn", () => {
  it("routes the official interrupt to the exact live session and turn", async () => {
    const directoryA = await makeWorkspace("route-a");
    const directoryB = await makeWorkspace("route-b");
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const startedA = yield* Deferred.make<string>();
          const startedB = yield* Deferred.make<string>();
          const interruptedA = yield* Deferred.make<string>();
          const interruptedB = yield* Deferred.make<string>();
          yield* scheduleHeldTurn(
            {
              directory: directoryA,
              interrupted: interruptedA,
              scheduler,
              started: startedA,
            },
            { prompt: "hold", sessionId: "session_route_a" },
          );
          yield* scheduleHeldTurn(
            {
              directory: directoryB,
              interrupted: interruptedB,
              scheduler,
              started: startedB,
            },
            { prompt: "hold", sessionId: "session_route_b" },
          );
          yield* Deferred.await(startedA).pipe(Effect.timeout("3 seconds"));
          yield* Deferred.await(startedB).pipe(Effect.timeout("3 seconds"));
          const acknowledgement = yield* scheduler.interruptRunningTurn({
            runtimeTurnId,
            sessionId: "session_route_a",
          });
          return {
            acknowledgement,
            interruptedA: yield* Deferred.isDone(interruptedA),
            interruptedB: yield* Deferred.isDone(interruptedB),
          };
        }),
      ),
    );

    expect(observed.acknowledgement).toEqual({ acknowledged: true });
    expect(observed.interruptedA).toBe(false);
    expect(observed.interruptedB).toBe(false);
    const writesA = await waitForWrites(
      directoryA,
      (writes) => interruptRecords(writes).length === 1,
    );
    const writesB = await readWriteLog(directoryB);
    expect(interruptRecords(writesA)).toEqual([
      {
        id: 5,
        method: "turn/interrupt",
        params: {
          threadId: "runtime_thread_01",
          turnId: runtimeTurnId,
        },
      },
    ]);
    expect(interruptRecords(writesB)).toEqual([]);
  });

  it("rejects a mismatched or missing live turn without a native write", async () => {
    const directory = await makeWorkspace("mismatch");
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const started = yield* Deferred.make<string>();
          const interrupted = yield* Deferred.make<string>();
          yield* scheduleHeldTurn(
            { directory, interrupted, scheduler, started },
            { prompt: "hold", sessionId: "session_mismatch" },
          );
          yield* Deferred.await(started).pipe(Effect.timeout("3 seconds"));
          const missingSession = yield* Effect.result(
            scheduler.interruptRunningTurn({
              runtimeTurnId,
              sessionId: "session_absent",
            }),
          );
          const mismatchedTurn = yield* Effect.result(
            scheduler.interruptRunningTurn({
              runtimeTurnId: "0198-turn-other",
              sessionId: "session_mismatch",
            }),
          );
          const noLive = yield* Effect.result(
            scheduler.interruptRunningTurn({
              runtimeTurnId,
              sessionId: "session_never_scheduled",
            }),
          );
          return { mismatchedTurn, missingSession, noLive };
        }),
      ),
    );

    expect(observed.missingSession._tag).toBe("Failure");
    expect(observed.mismatchedTurn._tag).toBe("Failure");
    expect(observed.noLive._tag).toBe("Failure");
    if (observed.missingSession._tag === "Failure") {
      expectUnavailable(observed.missingSession.failure);
    }
    if (observed.mismatchedTurn._tag === "Failure") {
      expectUnavailable(observed.mismatchedTurn.failure);
    }
    if (observed.noLive._tag === "Failure") {
      expectUnavailable(observed.noLive.failure);
    }
    expect(JSON.stringify(observed)).not.toContain("0198-turn-other");
    expect(interruptRecords(await readWriteLog(directory))).toEqual([]);
  });

  it("writes official turn/interrupt exactly once", async () => {
    const directory = await makeWorkspace("once");
    const acknowledgements = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const started = yield* Deferred.make<string>();
          const interrupted = yield* Deferred.make<string>();
          yield* scheduleHeldTurn(
            { directory, interrupted, scheduler, started },
            { prompt: "hold", sessionId: "session_once" },
          );
          yield* Deferred.await(started).pipe(Effect.timeout("3 seconds"));
          const first = yield* scheduler.interruptRunningTurn({
            runtimeTurnId,
            sessionId: "session_once",
          });
          const second = yield* scheduler.interruptRunningTurn({
            runtimeTurnId,
            sessionId: "session_once",
          });
          return [first, second] as const;
        }),
      ),
    );

    expect(acknowledgements).toEqual([
      { acknowledged: true },
      { acknowledged: true },
    ]);
    expect(interruptRecords(await readWriteLog(directory))).toHaveLength(1);
  });

  it("fails a hostile interrupt result with a redacted error", async () => {
    const directory = await makeWorkspace("hostile");
    const prompt = "hostile-interrupt";
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const started = yield* Deferred.make<string>();
          const interrupted = yield* Deferred.make<string>();
          const failed = yield* Deferred.make<string>();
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
            sessionId: "session_hostile",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return queuedTurn("session_hostile", prompt);
                }),
              onCompleted: () => Effect.void,
              onFailed: (failure) =>
                Deferred.succeed(failed, failure.reason).pipe(Effect.asVoid),
              onInterrupted: (turnId) =>
                Deferred.succeed(interrupted, turnId).pipe(Effect.asVoid),
              onStarted: ({ runtimeTurnId: startedRuntimeTurnId }) =>
                Deferred.succeed(started, startedRuntimeTurnId).pipe(
                  Effect.asVoid,
                ),
            },
            workingDirectory: directory,
          });
          yield* Deferred.await(started).pipe(Effect.timeout("3 seconds"));
          return yield* Effect.result(
            scheduler.interruptRunningTurn({
              runtimeTurnId,
              sessionId: "session_hostile",
            }),
          );
        }).pipe(Effect.withSpan("a1d.runtime-interrupt")),
      ),
    );

    expect(observed._tag).toBe("Failure");
    if (observed._tag !== "Failure") {
      throw new Error("expected hostile interrupt to fail closed");
    }
    expect(observed.failure).toMatchObject({
      code: "outcome_unknown",
      message: "The Codex turn interrupt failed.",
    });
    const serialized = JSON.stringify(observed);
    expect(serialized).not.toContain(prompt);
    expect(serialized).not.toContain("PAD_SECRET");
    expect(serialized).not.toContain("/Users");
    expect(serialized).not.toContain("actual");
    expect(interruptRecords(await readWriteLog(directory))).toHaveLength(1);
  });

  it("does not emit a second native interrupt after the turn has settled", async () => {
    const directory = await makeWorkspace("settled");
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const started = yield* Deferred.make<string>();
          const completed = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<string>();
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
            sessionId: "session_settled",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return queuedTurn("session_settled", "complete-now");
                }),
              onCompleted: () =>
                Deferred.succeed(completed, true).pipe(Effect.asVoid),
              onFailed: () => Effect.void,
              onInterrupted: (turnId) =>
                Deferred.succeed(interrupted, turnId).pipe(Effect.asVoid),
              onStarted: ({ runtimeTurnId: startedRuntimeTurnId }) =>
                Deferred.succeed(started, startedRuntimeTurnId).pipe(
                  Effect.asVoid,
                ),
            },
            workingDirectory: directory,
          });
          yield* Deferred.await(completed).pipe(Effect.timeout("3 seconds"));
          const late = yield* Effect.result(
            scheduler.interruptRunningTurn({
              runtimeTurnId,
              sessionId: "session_settled",
            }),
          );
          return {
            interrupted: yield* Deferred.isDone(interrupted),
            late,
          };
        }),
      ),
    );

    expect(observed.late._tag).toBe("Failure");
    if (observed.late._tag === "Failure") {
      expectUnavailable(observed.late.failure);
    }
    expect(observed.interrupted).toBe(false);
    expect(interruptRecords(await readWriteLog(directory))).toEqual([]);
  });

  it("treats Fiber interruption of the interrupt wait as cleanup, not settlement", async () => {
    const directory = await makeWorkspace("fiber");
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeTestScheduler();
          const started = yield* Deferred.make<string>();
          const completed = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<string>();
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
            sessionId: "session_fiber",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () =>
                Effect.sync(() => {
                  if (claimed) return;
                  claimed = true;
                  return queuedTurn("session_fiber", "slow-interrupt");
                }),
              onCompleted: () =>
                Deferred.succeed(completed, true).pipe(Effect.asVoid),
              onFailed: () => Effect.void,
              onInterrupted: (turnId) =>
                Deferred.succeed(interrupted, turnId).pipe(Effect.asVoid),
              onStarted: ({ runtimeTurnId: startedRuntimeTurnId }) =>
                Deferred.succeed(started, startedRuntimeTurnId).pipe(
                  Effect.asVoid,
                ),
            },
            workingDirectory: directory,
          });
          yield* Deferred.await(started).pipe(Effect.timeout("3 seconds"));
          const interruptFiber = yield* Effect.forkChild(
            scheduler.interruptRunningTurn({
              runtimeTurnId,
              sessionId: "session_fiber",
            }),
          );
          yield* Effect.yieldNow;
          yield* Fiber.interrupt(interruptFiber);
          const interruptedAfterCancel = yield* Deferred.isDone(interrupted);
          yield* Effect.tryPromise({
            catch: (error) =>
              makeNodeRuntimeError(
                "internal_error",
                error instanceof Error ? error.message : "barrier",
              ),
            try: () =>
              writeFile(
                join(directory, "complete-turn.barrier"),
                "completed\n",
                {
                  encoding: "utf8",
                  flag: "wx",
                  mode: 0o600,
                },
              ),
          });
          yield* Deferred.await(completed).pipe(Effect.timeout("3 seconds"));
          return {
            completed: true,
            interruptedAfterCancel,
            interruptedAfterComplete: yield* Deferred.isDone(interrupted),
          };
        }),
      ),
    );

    expect(observed.interruptedAfterCancel).toBe(false);
    expect(observed.interruptedAfterComplete).toBe(false);
    expect(observed.completed).toBe(true);
    expect(interruptRecords(await readWriteLog(directory))).toHaveLength(1);
  });
});
