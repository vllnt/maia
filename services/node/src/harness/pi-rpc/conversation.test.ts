import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeStream } from "@effect/platform-node-shared";
import { Effect, Fiber, Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildPiRpcLaunchPlan,
  type PiRpcFailure,
  piRpcFailure,
  type PiRpcLaunchPlan,
  type PiRpcProcess,
} from "./contract.js";
import {
  acquirePiRpcConversation,
  type PiRpcConversation,
} from "./conversation.js";
import { StrictLfJsonlDecoder } from "./jsonl.js";

const exactNode = "/opt/homebrew/opt/node@24/bin/node";
const installedPiRoot =
  "/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent";
const installedPiEntry = join(installedPiRoot, "dist", "cli.js");
const installedPiManifest = join(installedPiRoot, "package.json");
const installedPiShrinkwrap = join(installedPiRoot, "npm-shrinkwrap.json");
const children = new Set<ChildProcess>();

const driverSource = String.raw`
const { once } = require("node:events");
const mode = process.argv[1];
const sessionId = process.argv[2];
const requestedSessionFile = process.argv[3];
const sessionFile = mode === "wrong-session-file"
  ? requestedSessionFile.replace(/\.jsonl$/, ".wrong.jsonl")
  : requestedSessionFile;
let input = Buffer.alloc(0);
let hostileSent = false;
let streaming = false;
let stateRequestCount = 0;
const write = async (stream, text) => {
  if (!stream.write(text)) await once(stream, "drain");
};
const emit = (record, ending = "\n") =>
  write(process.stdout, JSON.stringify(record) + ending);
const response = (request, data, ending) =>
  emit({ type: "response", id: request.id, command: request.type, success: true, data }, ending);
const state = () => ({
  autoCompactionEnabled: false,
  followUpMode: "one-at-a-time",
  isCompacting: false,
  isStreaming: streaming,
  messageCount: 0,
  pendingMessageCount: 0,
  sessionFile,
  sessionId,
  sessionName: mode === "unicode" ? "before" + String.fromCharCode(8232) + "after" : "driver",
  steeringMode: "one-at-a-time",
  thinkingLevel: "off"
});
const hostile = async (request) => {
  if (hostileSent) return false;
  hostileSent = true;
  if (mode === "crlf") await response(request, undefined, "\r\n");
  else if (mode === "malformed") await write(process.stdout, "{bad-json}\n");
  else if (mode === "oversize") await emit({ type: "unknown", value: "x".repeat(1024 * 1024) });
  else if (mode === "invalid-response") await emit({ type: "response", id: request.id, command: request.type, success: "yes" });
  else return false;
  return true;
};
const handle = async (request) => {
  if (["crlf", "malformed", "oversize", "invalid-response"].includes(mode) && await hostile(request)) return;
  if (mode === "stderr-backpressure" && request.type === "set_auto_retry") {
    await write(process.stderr, "e".repeat(60 * 1024));
  }
  if (request.type === "set_session_name") {
    await emit({ type: "session_info_changed", name: request.name });
    await response(request);
    return;
  }
  if (request.type === "set_auto_retry" || request.type === "set_auto_compaction") {
    await response(request);
    return;
  }
  if (request.type === "get_state") {
    stateRequestCount += 1;
    const record = { type: "response", id: request.id, command: request.type, success: true, data: state() };
    if (mode === "exit-race" && stateRequestCount > 1) {
      process.stdout.write(JSON.stringify(record) + "\n", () => process.exit(0));
    } else if (mode === "state-delay" && stateRequestCount > 1) {
      setTimeout(() => void emit(record), 40);
    } else await emit(record);
    return;
  }
  if (request.type === "prompt") {
    if (mode === "prompt-hang") return;
    await response(request);
    streaming = true;
    if (mode !== "assistant-first") {
      await emit({ type: "message_end", message: { role: "user", content: request.message } });
    }
    if (mode === "forbidden-tool") {
      setTimeout(() => void emit({ type: "tool_execution_start" }), 10);
      return;
    }
    if (mode === "abort" || mode === "abort-hang") return;
    setTimeout(async () => {
      if (mode === "stdout-backpressure") {
        const update = JSON.stringify({ type: "message_update", delta: "x".repeat(4096) }) + "\n";
        for (let index = 0; index < 2048; index += 1) await write(process.stdout, update);
      }
      await emit({ type: "message_end", message: { role: "assistant", content: mode === "wire-id" ? request.id : "hello" + String.fromCharCode(8232) + "world" } });
      await emit({ type: "agent_end" });
      setTimeout(() => {
        streaming = false;
        void emit({ type: "agent_settled" });
      }, 100);
    }, 40);
    return;
  }
  if (request.type === "abort") {
    if (mode === "abort-hang") return;
    await emit({ type: "message_end", message: { role: "assistant", content: "aborted" } });
    streaming = false;
    await emit({ type: "agent_settled" });
    await response(request);
  }
};
process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  let newline;
  while ((newline = input.indexOf(10)) >= 0) {
    const line = input.subarray(0, newline);
    input = input.subarray(newline + 1);
    void handle(JSON.parse(line.toString("utf8")));
  }
});
process.stdin.resume();
`;

const waitForExit = (child: ChildProcess): Promise<void> =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((resolve) =>
        child.once("exit", () => {
          resolve();
        }),
      );

const stopChild = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 1000);
  try {
    await waitForExit(child);
  } finally {
    clearTimeout(timer);
  }
};

afterEach(async () => {
  await Promise.all([...children].map((child) => stopChild(child)));
  children.clear();
});

const processFailure = (message: string): PiRpcFailure =>
  piRpcFailure("transport_failed", message);

const makeProcess = (child: ChildProcess): PiRpcProcess => {
  children.add(child);
  const exit = new Promise<{ code: null | number; signal: null | string }>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        resolve({ code, signal });
      });
    },
  );
  if (child.stdin === null || child.stdout === null || child.stderr === null) {
    throw new TypeError("The Pi RPC test child is missing a stdio pipe.");
  }
  const input = child.stdin;
  const output = child.stdout;
  const error = child.stderr;
  return {
    exit: Effect.tryPromise({
      catch: () => processFailure("The Pi RPC test child exit failed."),
      try: () => exit,
    }),
    shutdown: Effect.promise(() => stopChild(child)),
    standardError: NodeStream.fromReadable<Uint8Array, PiRpcFailure>({
      evaluate: () => error,
      onError: () => processFailure("The Pi RPC test stderr failed."),
    }),
    standardInput: {
      write: (bytes) =>
        Effect.callback<true, PiRpcFailure>((resume) => {
          if (input.destroyed || !input.writable) {
            resume(
              Effect.fail(processFailure("The Pi RPC test stdin closed.")),
            );
            return;
          }
          input.write(bytes, (writeError) => {
            resume(
              writeError === undefined || writeError === null
                ? Effect.succeed(true)
                : Effect.fail(processFailure("The Pi RPC test write failed.")),
            );
          });
        }).pipe(Effect.asVoid),
    },
    standardOutput: NodeStream.fromReadable<Uint8Array, PiRpcFailure>({
      evaluate: () => output,
      onError: () => processFailure("The Pi RPC test stdout failed."),
    }),
  };
};

const sha = "a".repeat(64);
const freshActivation = {
  kind: "fresh" as const,
  sessionId: "test-session",
};

const makePlan = (
  root: string,
  activation: PiRpcLaunchPlan["activation"] = freshActivation,
): PiRpcLaunchPlan =>
  buildPiRpcLaunchPlan({
    activation,
    artifact: {
      entryPath: "/opt/maia/pi/dist/cli.js",
      entrySha256: sha,
      interpreterPath: exactNode,
      interpreterSha256: sha,
      interpreterVersion: "24.19.0",
      packageClosureSha256: sha,
      packageName: "@earendil-works/pi-coding-agent",
      packageVersion: "0.84.2",
    },
    nodePrivateRoot: root,
    workingDirectory: root,
  });

const spawnDriver = (mode: string, plan: PiRpcLaunchPlan): PiRpcProcess =>
  makeProcess(
    spawn(
      process.execPath,
      [
        "--eval",
        driverSource,
        mode,
        plan.activation.sessionId,
        plan.activation.sessionFile ??
          join(plan.sessionDirectory, `${plan.activation.sessionId}.jsonl`),
      ],
      { env: {}, stdio: ["pipe", "pipe", "pipe"] },
    ),
  );

const withFixture = async <TValue>(
  run: (root: string, plan: PiRpcLaunchPlan) => Promise<TValue>,
): Promise<TValue> => {
  const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-"));
  try {
    return await run(root, makePlan(root));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

const openDriver = <TValue>(
  mode: string,
  plan: PiRpcLaunchPlan,
  use: (conversation: PiRpcConversation) => Effect.Effect<TValue, PiRpcFailure>,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(
        acquirePiRpcConversation(spawnDriver(mode, plan), plan),
        use,
      ),
    ),
  );

describe("Pi RPC conversation adapter", () => {
  it("iteratively decodes a chunk containing many tiny records", () => {
    const decoder = new StrictLfJsonlDecoder(64, 20_000);
    const records = decoder.accept(Buffer.from("{}\n".repeat(20_000)));
    expect(records).toHaveLength(20_000);
    decoder.finish();
  });

  it("bounds the number of decoded records materialized from one chunk", () => {
    const decoder = new StrictLfJsonlDecoder(64, 4096);
    expect(() => decoder.accept(Buffer.from("{}\n".repeat(4097)))).toThrow(
      expect.objectContaining({ reason: "output_limit_exceeded" }),
    );
  });

  it("decodes a near-limit record fragmented one byte at a time", () => {
    const decoder = new StrictLfJsonlDecoder(512 * 1024, 4);
    const value = "x".repeat(256 * 1024);
    const encoded = Buffer.from(`${JSON.stringify({ value })}\n`);
    const records = [...encoded].flatMap((byte) =>
      decoder.accept(Uint8Array.of(byte)),
    );
    decoder.finish();
    expect(records).toEqual([{ value }]);
  });

  it("builds a fixed cooperative launch without caller PATH and exact resume", async () => {
    await withFixture(async (root, fresh) => {
      expect(fresh.executable).toBe(exactNode);
      expect(fresh.arguments_).toEqual(
        expect.arrayContaining([
          "--mode",
          "rpc",
          "--no-tools",
          "--no-extensions",
          "--no-skills",
          "--no-prompt-templates",
          "--no-themes",
          "--no-context-files",
          "--no-approve",
          "--offline",
        ]),
      );
      expect(fresh.environment).not.toHaveProperty("PATH");
      const sessionFile = join(fresh.sessionDirectory, "test-session.jsonl");
      const prepared = makePlan(root, {
        kind: "fresh",
        sessionFile,
        sessionId: "test-session",
      });
      expect(prepared.arguments_).toContain("--session");
      expect(prepared.arguments_).not.toContain("--session-id");
      const resumed = makePlan(root, {
        kind: "resume",
        sessionFile,
        sessionId: "test-session",
      });
      expect(resumed.arguments_).toContain("--session");
      expect(resumed.arguments_).not.toContain("--session-id");
      expect(() =>
        makePlan(root, {
          kind: "resume",
          sessionFile: join(root, "outside.jsonl"),
          sessionId: "test-session",
        }),
      ).toThrow(/node-private session directory/u);
      expect(() =>
        makePlan(root, { kind: "fresh", sessionId: "../escape" }),
      ).toThrow(/session id is invalid/u);
      await openDriver("unicode", resumed, (conversation) =>
        Effect.sync(() => {
          expect(conversation.activation).toMatchObject({
            kind: "resume",
            promptReplay: "never",
            sessionFile,
          });
        }),
      );
      await expect(
        openDriver("wrong-session-file", prepared, () => Effect.void),
      ).rejects.toMatchObject({ reason: "protocol_invalid" });
      expect(() =>
        buildPiRpcLaunchPlan({
          activation: prepared.activation,
          artifact: { ...prepared.artifact, packageVersion: "0.84.1" },
          nodePrivateRoot: root,
          workingDirectory: root,
        }),
      ).toThrow(/exact 0\.84\.2 package format/u);
    });
  });

  it("separates prompt acceptance, message_end, and agent_settled", async () => {
    await withFixture(async (_root, plan) => {
      const result = await openDriver("unicode", plan, (conversation) =>
        Effect.gen(function* () {
          const prompt = yield* conversation.prompt({
            message: "hello",
            requestId: "prompt-1",
          });
          const early = yield* prompt.messageEnd.pipe(
            Effect.timeoutOption("10 millis"),
          );
          const messageEnd = yield* prompt.messageEnd;
          const settledBeforeAgentSettled = yield* prompt.settled.pipe(
            Effect.timeoutOption("10 millis"),
          );
          const settled = yield* prompt.settled;
          return {
            acceptance: prompt.acceptance,
            early,
            messageEnd,
            settled,
            settledBeforeAgentSettled,
          };
        }),
      );
      expect(result.acceptance).toBe("accepted");
      expect(Option.isNone(result.early)).toBe(true);
      expect(result.messageEnd).toMatchObject({
        message: { content: "hello world", role: "assistant" },
        state: "message_end",
      });
      expect(Option.isNone(result.settledBeforeAgentSettled)).toBe(true);
      expect(result.settled).toMatchObject({
        messageEndCount: 2,
        messages: [{ role: "user" }, { role: "assistant" }],
        state: "agent_settled",
      });
    });
  });

  it("does not reuse a recently completed request identifier", async () => {
    await withFixture(async (_root, plan) => {
      const reason = await openDriver("unicode", plan, (conversation) =>
        Effect.gen(function* () {
          const prompt = yield* conversation.prompt({
            message: "first",
            requestId: "prompt-reused",
          });
          yield* prompt.settled;
          yield* Effect.yieldNow;
          return yield* conversation
            .prompt({ message: "second", requestId: "prompt-reused" })
            .pipe(
              Effect.match({
                onFailure: (failure) => failure.reason,
                onSuccess: () => "accepted" as const,
              }),
            );
        }),
      );
      expect(reason).toBe("saturated");
    });
  });

  it("uses a monotonic wire id distinct from the caller request id", async () => {
    await withFixture(async (_root, plan) => {
      const observation = await openDriver("wire-id", plan, (conversation) =>
        Effect.gen(function* () {
          const prompt = yield* conversation.prompt({
            message: "show wire id",
            requestId: "caller-visible-id",
          });
          return yield* prompt.messageEnd;
        }),
      );
      expect(observation).toMatchObject({
        message: { content: expect.stringMatching(/^maia\.pi\.rpc\./u) },
        state: "message_end",
      });
      expect(observation).not.toMatchObject({
        message: { content: "caller-visible-id" },
      });
    });
  });

  it("publishes settlement only after releasing the active prompt slot", async () => {
    await withFixture(async (_root, plan) => {
      const acceptance = await openDriver("unicode", plan, (conversation) =>
        Effect.gen(function* () {
          const first = yield* conversation.prompt({
            message: "first",
            requestId: "prompt-1",
          });
          yield* first.settled;
          const second = yield* conversation.prompt({
            message: "second",
            requestId: "prompt-2",
          });
          yield* second.settled;
          return second.acceptance;
        }),
      );
      expect(acceptance).toBe("accepted");
    });
  });

  it("accepts settlement before the abort acknowledgement", async () => {
    await withFixture(async (_root, plan) => {
      const result = await openDriver("abort", plan, (conversation) =>
        Effect.gen(function* () {
          yield* conversation.prompt({
            message: "wait",
            requestId: "prompt-1",
          });
          const aborted = yield* conversation.abort({ requestId: "abort-1" });
          return {
            acknowledged: aborted.acknowledged,
            settlement: yield* aborted.settlement,
          };
        }),
      );
      expect(result).toMatchObject({
        acknowledged: true,
        settlement: { messageEndCount: 2, state: "agent_settled" },
      });
    });
  });

  it("rejects an oversized prompt before Pi acceptance", async () => {
    await withFixture(async (_root, plan) => {
      const failure = await openDriver("unicode", plan, (conversation) =>
        conversation
          .prompt({
            message: "x".repeat(48 * 1024 + 1),
            requestId: "prompt-1",
          })
          .pipe(
            Effect.match({
              onFailure: (value) => value,
              onSuccess: (): PiRpcFailure => {
                throw new TypeError(
                  "The oversized Pi RPC prompt was accepted.",
                );
              },
            }),
          ),
      );
      expect(failure.reason).toBe("invalid_request");
    });
  });

  it("fails closed if Pi emits a disabled tool surface", async () => {
    await withFixture(async (_root, plan) => {
      const failure = await openDriver("forbidden-tool", plan, (conversation) =>
        Effect.gen(function* () {
          yield* conversation.prompt({
            message: "no tools",
            requestId: "prompt-1",
          });
          return yield* Effect.flip(conversation.failure);
        }),
      );
      expect(failure.reason).toBe("lifecycle_invalid");
    });
  });

  it("retains cleanup_unknown instead of swallowing shutdown failure", async () => {
    await withFixture(async (_root, plan) => {
      const baseProcess = spawnDriver("forbidden-tool", plan);
      const process_: PiRpcProcess = {
        ...baseProcess,
        shutdown: Effect.fail(processFailure("Synthetic shutdown failure.")),
      };
      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            acquirePiRpcConversation(process_, plan),
            (conversation) =>
              Effect.gen(function* () {
                yield* conversation.prompt({
                  message: "fail cleanup",
                  requestId: "prompt-1",
                });
                const failure = yield* Effect.flip(conversation.failure);
                const cleanup = yield* conversation.cleanup;
                return { cleanup, failure };
              }),
          ),
        ),
      );
      expect(result.failure.reason).toBe("lifecycle_invalid");
      expect(result.cleanup).toMatchObject({
        failure: { reason: "transport_failed" },
        state: "cleanup_unknown",
      });
    });
  });

  it("bounds a non-settling shutdown and retains cleanup_unknown", async () => {
    await withFixture(async (_root, plan) => {
      const baseProcess = spawnDriver("forbidden-tool", plan);
      const process_: PiRpcProcess = {
        ...baseProcess,
        shutdown: Effect.never,
      };
      const cleanup = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            acquirePiRpcConversation(process_, plan),
            (conversation) =>
              Effect.gen(function* () {
                yield* conversation.prompt({
                  message: "timeout cleanup",
                  requestId: "prompt-1",
                });
                yield* Effect.flip(conversation.failure);
                return yield* conversation.cleanup;
              }),
          ),
        ),
      );
      expect(cleanup).toMatchObject({
        failure: { reason: "cleanup_unknown" },
        state: "cleanup_unknown",
      });
    });
  });

  it("fails closed if Pi omits the leading user message_end", async () => {
    await withFixture(async (_root, plan) => {
      const failure = await openDriver(
        "assistant-first",
        plan,
        (conversation) =>
          Effect.gen(function* () {
            const prompt = yield* conversation.prompt({
              message: "out of order",
              requestId: "prompt-1",
            });
            return yield* prompt.settled.pipe(
              Effect.match({
                onFailure: (value) => value,
                onSuccess: (): PiRpcFailure => {
                  throw new TypeError("The out-of-order prompt settled.");
                },
              }),
            );
          }),
      );
      expect(failure.reason).toBe("lifecycle_invalid");
    });
  });

  it("allows identity-safe get_state while a prompt is streaming", async () => {
    await withFixture(async (_root, plan) => {
      const result = await openDriver("unicode", plan, (conversation) =>
        Effect.gen(function* () {
          const prompt = yield* conversation.prompt({
            message: "observe",
            requestId: "prompt-1",
          });
          const liveState = yield* conversation.getState;
          const settlement = yield* prompt.settled;
          return { liveState, settlement };
        }),
      );
      expect(result.liveState.isStreaming).toBe(true);
      expect(result.settlement.state).toBe("agent_settled");
    });
  });

  it("releases interrupted request admission before delayed responses arrive", async () => {
    await withFixture(async (_root, plan) => {
      const state = await openDriver("state-delay", plan, (conversation) =>
        Effect.gen(function* () {
          const interrupted = yield* Effect.forEach(
            Array.from({ length: 8 }),
            () => conversation.getState.pipe(Effect.timeoutOption("1 millis")),
            { concurrency: "unbounded" },
          );
          expect(interrupted.every(Option.isNone)).toBe(true);
          yield* Effect.sleep("60 millis");
          return yield* conversation.getState;
        }),
      );
      expect(state.sessionId).toBe(plan.activation.sessionId);
    });
  });

  it.each([
    ["prompt-hang", "prompt_acceptance_unknown"],
    ["abort-hang", "request_outcome_unknown"],
  ] as const)(
    "fails closed when an in-flight %s request is interrupted",
    async (mode, reason) => {
      await withFixture(async (_root, plan) => {
        const failure = await openDriver(mode, plan, (conversation) =>
          Effect.gen(function* () {
            if (mode === "abort-hang") {
              yield* conversation.prompt({
                message: "wait",
                requestId: "prompt-1",
              });
            }
            const operation =
              mode === "prompt-hang"
                ? conversation
                    .prompt({
                      message: "wait",
                      requestId: "prompt-1",
                    })
                    .pipe(Effect.asVoid)
                : conversation
                    .abort({ requestId: "abort-1" })
                    .pipe(Effect.asVoid);
            const fiber = yield* operation.pipe(
              Effect.forkChild({ startImmediately: true }),
            );
            yield* Effect.sleep("20 millis");
            yield* Fiber.interrupt(fiber);
            return yield* Effect.flip(conversation.failure);
          }),
        );
        expect(failure.reason).toBe(reason);
      });
    },
  );

  it.each([
    ["crlf", "protocol_invalid"],
    ["invalid-response", "protocol_invalid"],
    ["malformed", "protocol_invalid"],
    ["oversize", "output_limit_exceeded"],
  ] as const)(
    "rejects hostile %s output at the real process boundary",
    async (mode, reason) => {
      await withFixture(async (_root, plan) => {
        await expect(
          openDriver(mode, plan, () => Effect.void),
        ).rejects.toMatchObject({ reason });
      });
    },
  );

  it.each(["stderr-backpressure", "stdout-backpressure"])(
    "drains %s without deadlock",
    async (mode) => {
      await withFixture(async (_root, plan) => {
        await openDriver(mode, plan, (conversation) =>
          Effect.gen(function* () {
            const prompt = yield* conversation.prompt({
              message: "drain",
              requestId: "prompt-1",
            });
            if (mode === "stdout-backpressure") yield* prompt.settled;
          }),
        );
      });
    },
    15_000,
  );

  it("preserves the buffered get_state response across an exit race", async () => {
    await withFixture(async (_root, plan) => {
      const result = await openDriver("exit-race", plan, (conversation) =>
        Effect.gen(function* () {
          const exit = yield* conversation.processExit;
          const failure = yield* Effect.flip(conversation.failure);
          return { exit, failure };
        }),
      );
      expect(result.exit.code).toBe(0);
      expect(result.exit.signal).toBeNull();
      expect(result.failure.reason).toBe("runtime_exited");
    });
  });
});

const hashFile = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

const installedPiAvailable = [
  exactNode,
  installedPiEntry,
  installedPiManifest,
  installedPiShrinkwrap,
].every(existsSync);

it.runIf(installedPiAvailable)(
  "probes installed Pi get_state under exact Node 24 without a model turn",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-pi-installed-"));
    try {
      const manifest = JSON.parse(
        await readFile(installedPiManifest, "utf8"),
      ) as { name: string; version: string };
      const plan = buildPiRpcLaunchPlan({
        activation: {
          kind: "fresh",
          sessionId: "00000000-0000-4000-8000-000000000001",
        },
        artifact: {
          entryPath: installedPiEntry,
          entrySha256: await hashFile(installedPiEntry),
          interpreterPath: exactNode,
          interpreterSha256: await hashFile(exactNode),
          interpreterVersion: "24.19.0",
          packageClosureSha256: await hashFile(installedPiShrinkwrap),
          packageName: manifest.name,
          packageVersion: manifest.version,
        },
        nodePrivateRoot: root,
        workingDirectory: root,
      });
      await Promise.all(
        [
          plan.agentDirectory,
          plan.homeDirectory,
          plan.sessionDirectory,
          plan.temporaryDirectory,
        ].map((directory) =>
          mkdir(directory, { mode: 0o700, recursive: true }),
        ),
      );
      const child = spawn(plan.executable, plan.arguments_, {
        cwd: plan.workingDirectory,
        env: plan.environment,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const state = await Effect.runPromise(
        Effect.scoped(
          Effect.map(
            acquirePiRpcConversation(makeProcess(child), plan),
            (value) => value.getState,
          ).pipe(Effect.flatten),
        ),
      );
      expect(process.version).toBe("v24.19.0");
      expect(manifest).toMatchObject({
        name: "@earendil-works/pi-coding-agent",
        version: "0.84.2",
      });
      expect(state).toMatchObject({
        isStreaming: false,
        pendingMessageCount: 0,
        sessionId: plan.activation.sessionId,
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
  15_000,
);
