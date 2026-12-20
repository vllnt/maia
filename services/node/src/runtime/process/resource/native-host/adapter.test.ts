import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Fiber, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import type { RegisteredProcessResourceLaunchRequest } from "../contract/index.js";

import {
  NativeProcessHostAdapter,
  nativeProcessHostAdapterLayer,
} from "./adapter.js";
import type { NativeProcessHostArtifactExpectation } from "./artifact/index.js";
import type {
  NativeProcessHostBootstrap,
  NativeProcessHostHelperExit,
  NativeProcessHostTransport,
} from "./bootstrap/index.js";

const roots: string[] = [];
const noSignal: null = JSON.parse("null");

const fixtureSource = String.raw`#!/usr/bin/env node
const crypto = require("node:crypto");
const fs = require("node:fs");
const MAGIC = Buffer.from("MAIAPH03", "ascii");
const DOMAIN = Buffer.from("maia.process-host/v3/prepared\0", "ascii");
const mode = process.env.MAIA_FIXTURE_MODE || "normal";
const sentinel = process.env.MAIA_FIXTURE_SENTINEL;
let pending = Buffer.alloc(0);
let nonce;
const frame = (type, payload = Buffer.alloc(0)) => {
  const value = Buffer.alloc(48 + payload.length);
  MAGIC.copy(value, 0);
  value.writeUInt16BE(3, 8);
  value.writeUInt16BE(type, 10);
  value.writeUInt32BE(payload.length, 12);
  nonce.copy(value, 16);
  payload.copy(value, 48);
  return value;
};
const emit = (value) => {
  if (mode === "fragmented") {
    process.stdout.write(value.subarray(0, 7));
    process.stdout.write(value.subarray(7, 31));
    process.stdout.write(value.subarray(31));
  } else process.stdout.write(value);
};
const cleanup = () => {
  const body = Buffer.alloc(2);
  body.writeUInt16BE(2);
  emit(frame(0x8008, body));
  process.stdout.end();
};
const exit = (terminated = false) => {
  const body = Buffer.alloc(8);
  body.writeUInt16BE(terminated ? 0 : 1, 0);
  body.writeUInt16BE(terminated ? 6 : 0, 2);
  body.writeUInt32BE(0, 4);
  emit(frame(0x8006, body));
  cleanup();
};
const prepared = (payload) => {
  const body = Buffer.alloc(44);
  payload.copy(body, 0, 0, 4);
    body.writeBigUInt64BE(8n, 4);
  crypto.createHash("sha256").update(DOMAIN).update(nonce).update(payload).digest().copy(body, 12);
  emit(frame(0x8001, body));
};
const snapshot = () => {
  const body = Buffer.alloc(168);
  body.writeBigUInt64BE(8n, 0);
  for (let offset = 16; offset < 88; offset += 8) body.writeBigUInt64BE(1n, offset);
  for (let offset = 96; offset < body.length; offset += 8) body.writeBigUInt64BE(1n, offset);
  emit(frame(0x8005, body));
};
const handle = (value) => {
  const type = value.readUInt16BE(10);
  const payload = value.subarray(48);
  nonce = value.subarray(16, 48);
  if (type === 1) {
    if (mode === "malformed") {
      process.stdout.end(Buffer.alloc(48));
      return;
    }
    if (mode === "wrong-order") emit(frame(0x8002, Buffer.alloc(10)));
    else prepared(payload);
  }
  if (type === 2) {
    if (sentinel) fs.writeFileSync(sentinel, "started\n");
    const started = Buffer.alloc(10);
    started.writeBigUInt64BE(1n);
    emit(frame(0x8002, started));
    snapshot();
    emit(frame(0x8003, Buffer.from("hello")));
    emit(frame(0x8004, Buffer.from("warn")));
    exit();
  }
  if (type === 5) exit(true);
};
const drain = () => {
  while (pending.length >= 48) {
    const length = 48 + pending.readUInt32BE(12);
    if (pending.length < length) return;
    const value = pending.subarray(0, length);
    pending = pending.subarray(length);
    handle(value);
  }
};
process.stdin.on("data", (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  drain();
});
process.stdin.on("end", () => process.exit(0));
`;

const fixtureError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

const childExit = (
  child: ChildProcessWithoutNullStreams,
): Effect.Effect<NativeProcessHostHelperExit, NodeRuntimeError> =>
  Effect.callback((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(
        Effect.succeed({ code: child.exitCode, signal: child.signalCode }),
      );
      return;
    }
    const onError = (): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.fail(fixtureError("fixture error")));
    };
    const onExit = (code: null | number, signal: null | string): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.succeed({ code, signal }));
    };
    child.once("error", onError);
    child.once("exit", onExit);
    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
    });
  });

const writeChild = (
  child: ChildProcessWithoutNullStreams,
  bytes: Uint8Array,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    child.stdin.write(Buffer.from(bytes), (error) => {
      resume(
        error === null || error === undefined
          ? Effect.void
          : Effect.fail(fixtureError("fixture write failed")),
      );
    });
  });

const fixtureTransport = (
  child: ChildProcessWithoutNullStreams,
): NativeProcessHostTransport => ({
  abortHelper: Effect.sync(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }),
  closeInput: Effect.sync(() => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }),
  exit: childExit(child),
  read: Stream.fromAsyncIterable(child.stdout, (error) =>
    asNodeRuntimeError(
      error,
      "transport_failed",
      "The process-host fixture output failed.",
    ),
  ),
  write: (bytes) => writeChild(child, bytes),
});

const spawnFixture = (
  path: string,
  mode: string,
  sentinel: string | undefined,
): Effect.Effect<ChildProcessWithoutNullStreams, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const child = spawn(process.execPath, [path], {
      env: {
        ["MAIA_FIXTURE_MODE"]: mode,
        ...(sentinel === undefined
          ? {}
          : { ["MAIA_FIXTURE_SENTINEL"]: sentinel }),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const onError = (): void => {
      child.off("error", onError);
      child.off("spawn", onSpawn);
      resume(Effect.fail(fixtureError("fixture spawn failed")));
    };
    const onSpawn = (): void => {
      child.off("error", onError);
      child.off("spawn", onSpawn);
      resume(Effect.succeed(child));
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
    return Effect.sync(() => {
      child.off("error", onError);
      child.off("spawn", onSpawn);
      child.kill("SIGKILL");
    });
  });

const fixtureBootstrap = (
  mode: string,
  sentinel?: string,
): NativeProcessHostBootstrap => ({
  // Test evidence for adapter framing and races, not native containment or
  // production artifact-to-process binding.
  open: (artifact) =>
    Effect.acquireRelease(
      spawnFixture(artifact.path, mode, sentinel),
      (child) =>
        Effect.sync(() => {
          child.stdin.destroy();
          child.stdout.destroy();
          child.stderr.destroy();
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
          }
        }),
    ).pipe(Effect.map(fixtureTransport)),
});

const makeArtifact = async (): Promise<{
  readonly expectation: NativeProcessHostArtifactExpectation;
  readonly root: string;
}> => {
  const root = await mkdtemp(join(tmpdir(), "maia-host-adapter-"));
  roots.push(root);
  const path = join(root, "maia-process-host-fixture");
  await writeFile(path, fixtureSource, { mode: 0o700 });
  await chmod(path, 0o700);
  return {
    expectation: {
      basename: "maia-process-host-fixture",
      nodeExecutablePath: join(root, "maia-node"),
      protocolVersion: 3,
      sha256: createHash("sha256").update(fixtureSource).digest("hex"),
      targetTriple: "darwin-arm64",
    },
    root,
  };
};

const request = (): RegisteredProcessResourceLaunchRequest => ({
  arguments_: ["status"],
  environment: { ["LANG"]: "C" },
  executable: "/usr/bin/git",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: { commandId: "command_1", kind: "git-inspection" },
  selectedTier: "vouched_runtime",
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
});

const collectText = (stream: Stream.Stream<Uint8Array, NodeRuntimeError>) =>
  Stream.runCollect(stream).pipe(
    Effect.map((chunks) => Buffer.concat([...chunks]).toString("utf8")),
  );

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("Effect NativeProcessHost adapter", () => {
  it("registers PREPARED before START and preserves framed output and cleanup", async () => {
    const artifact = await makeArtifact();
    const sentinel = join(artifact.root, "started");
    let registered = false;
    const result = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: (prepared) =>
                Effect.sync(() => {
                  expect(prepared.capabilityBitmap).toBe(8n);
                  registered = true;
                  return { treeId: "process_fixture" };
                }),
              request: request(),
              targetTriple: "darwin-arm64",
            });
            expect(registered).toBe(true);
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            const stderr = yield* collectText(process_.standardError).pipe(
              Effect.forkChild,
            );
            return {
              cleanup: yield* process_.cleanup,
              exit: yield* process_.exit,
              latest: yield* process_.latestSnapshot,
              stderr: yield* Fiber.join(stderr),
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(
        Effect.provide(
          nativeProcessHostAdapterLayer({
            artifact: artifact.expectation,
            bootstrap: fixtureBootstrap("fragmented", sentinel),
          }),
        ),
      ),
    );
    await expect(access(sentinel)).resolves.toBeUndefined();
    expect(result).toMatchObject({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stderr: "warn",
      stdout: "hello",
    });
    expect(result.latest?.capabilityBitmap).toBe(8n);
  });

  it.each(["malformed", "wrong-order"])(
    "fails closed on %s helper output",
    async (mode) => {
      const artifact = await makeArtifact();
      let registered = false;
      const result = await Effect.runPromise(
        Effect.result(
          Effect.scoped(
            NativeProcessHostAdapter.use((adapter) =>
              adapter.launch({
                registerPrepared: () =>
                  Effect.sync(() => {
                    registered = true;
                    return { treeId: "must_not_register" };
                  }),
                request: request(),
                targetTriple: "darwin-arm64",
              }),
            ),
          ).pipe(
            Effect.provide(
              nativeProcessHostAdapterLayer({
                artifact: artifact.expectation,
                bootstrap: fixtureBootstrap(mode),
              }),
            ),
          ),
        ),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { code: "frame_invalid" },
      });
      expect(registered).toBe(false);
    },
  );

  it("refuses a lease for a helper that is not the Linux one, before it starts a helper", async () => {
    const artifact = await makeArtifact();
    const sentinel = join(artifact.root, "must-not-start");
    const result = await Effect.runPromise(
      Effect.result(
        Effect.scoped(
          NativeProcessHostAdapter.use((adapter) =>
            adapter.launch({
              lease: { milliseconds: 1000, token: Buffer.alloc(32, 1) },
              registerPrepared: () =>
                Effect.succeed({ treeId: "must_not_register" }),
              request: request(),
              targetTriple: "darwin-arm64",
            }),
          ),
        ).pipe(
          Effect.provide(
            nativeProcessHostAdapterLayer({
              artifact: artifact.expectation,
              bootstrap: fixtureBootstrap("normal", sentinel),
            }),
          ),
        ),
      ),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
    await expect(access(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("hands the cgroup a helper must join to its bootstrap, and none when there is none", async () => {
    const artifact = await makeArtifact();
    const opened: (string | undefined)[] = [];
    const inner = fixtureBootstrap("normal");
    const bootstrap: NativeProcessHostBootstrap = {
      open: (file, launchRequest, launch) => {
        opened.push(launch?.placement);
        return inner.open(file, launchRequest, launch);
      },
    };
    const launch = (placement?: string) =>
      Effect.runPromise(
        Effect.result(
          Effect.scoped(
            NativeProcessHostAdapter.use((adapter) =>
              adapter.launch({
                ...(placement === undefined ? {} : { placement }),
                registerPrepared: () =>
                  Effect.fail(
                    makeNodeRuntimeError("storage_failed", "injected failure"),
                  ),
                request: request(),
                targetTriple: "darwin-arm64",
              }),
            ),
          ).pipe(
            Effect.provide(
              nativeProcessHostAdapterLayer({
                artifact: artifact.expectation,
                bootstrap,
              }),
            ),
          ),
        ),
      );
    await launch("/user.slice/maia-helpers-dev.service/holder");
    await launch();
    expect(opened).toEqual([
      "/user.slice/maia-helpers-dev.service/holder",
      undefined,
    ]);
  });

  it("never sends START when durable registration fails", async () => {
    const artifact = await makeArtifact();
    const sentinel = join(artifact.root, "must-not-start");
    const result = await Effect.runPromise(
      Effect.result(
        Effect.scoped(
          NativeProcessHostAdapter.use((adapter) =>
            adapter.launch({
              registerPrepared: () =>
                Effect.fail(
                  makeNodeRuntimeError("storage_failed", "injected failure"),
                ),
              request: request(),
              targetTriple: "darwin-arm64",
            }),
          ),
        ).pipe(
          Effect.provide(
            nativeProcessHostAdapterLayer({
              artifact: artifact.expectation,
              bootstrap: fixtureBootstrap("normal", sentinel),
            }),
          ),
        ),
      ),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "storage_failed" },
    });
    await expect(access(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
