import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { NodeStream } from "@effect/platform-node-shared";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildPiRpcLaunchPlan,
  type PiRpcFailure,
  piRpcFailure,
  type PiRpcLaunchPlan,
  type PiRpcProcess,
  type PiRpcProcessExit,
} from "./contract/index.js";
import { acquirePiRpcConversation } from "./conversation.js";
import { resolveBundledPiRpcArtifact } from "./session-open.js";

const roots = new Set<string>();
const children = new Set<ChildProcess>();

afterEach(async () => {
  children.forEach((child) => {
    child.kill("SIGTERM");
  });
  children.clear();
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const processFailure = (message: string): PiRpcFailure =>
  piRpcFailure("transport_failed", message);

const makeProcess = (child: ChildProcess): PiRpcProcess => {
  children.add(child);
  const input = child.stdin;
  const output = child.stdout;
  const error = child.stderr;
  if (!input || !output || !error) {
    throw new TypeError("The Pi RPC child is missing a stdio pipe.");
  }
  return {
    exit: Effect.tryPromise({
      catch: () => processFailure("The Pi RPC child exit failed."),
      try: () =>
        new Promise<PiRpcProcessExit>((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code, signal) => {
            resolve({ code, signal });
          });
        }),
    }),
    shutdown: Effect.sync(() => {
      child.kill("SIGTERM");
    }),
    standardError: NodeStream.fromReadable<Uint8Array, PiRpcFailure>({
      evaluate: () => error,
      onError: () => processFailure("The Pi RPC stderr failed."),
    }),
    standardInput: {
      write: (bytes) =>
        Effect.callback<true, PiRpcFailure>((resume) => {
          input.write(bytes, (writeError) => {
            resume(
              writeError
                ? Effect.fail(processFailure("The Pi RPC stdin write failed."))
                : Effect.succeed(true),
            );
          });
        }).pipe(Effect.asVoid),
    },
    standardOutput: NodeStream.fromReadable<Uint8Array, PiRpcFailure>({
      evaluate: () => output,
      onError: () => processFailure("The Pi RPC stdout failed."),
    }),
  };
};

const preparePlanTree = async (plan: PiRpcLaunchPlan): Promise<void> => {
  const paths = [
    dirname(dirname(dirname(plan.sessionDirectory))),
    dirname(dirname(plan.sessionDirectory)),
    dirname(plan.sessionDirectory),
    plan.agentDirectory,
    plan.homeDirectory,
    plan.sessionDirectory,
    plan.temporaryDirectory,
  ];
  await paths.reduce(async (previous, path) => {
    await previous;
    await mkdir(path, { mode: 0o700, recursive: true });
    await chmod(path, 0o700);
  }, Promise.resolve());
};

describe("bundled Pi RPC session artifact", () => {
  it("resolves official Pi 0.87.1 from the Agent package closure", () => {
    const artifact = resolveBundledPiRpcArtifact();
    expect(artifact.packageName).toBe("@earendil-works/pi-coding-agent");
    expect(artifact.packageVersion).toBe("0.87.1");
    expect(artifact.entryPath.endsWith("/dist/bundle/cli.js")).toBe(true);
    expect(artifact.interpreterVersion).toBe("24.19.0");
  });

  it("handshakes official Pi --mode rpc without a model turn", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-live-"));
    roots.add(root);
    await chmod(root, 0o700);
    const artifact = resolveBundledPiRpcArtifact();
    const sessionId = "session_live_handshake";
    const sessionFile = join(
      root,
      "harness",
      "pi-rpc",
      sessionId,
      "sessions",
      `${sessionId}.jsonl`,
    );
    const plan = buildPiRpcLaunchPlan({
      activation: { kind: "fresh", sessionFile, sessionId },
      artifact,
      nodePrivateRoot: root,
      workingDirectory: root,
    });
    await preparePlanTree(plan);
    await writeFile(sessionFile, "", { mode: 0o600 });
    const child = spawn(plan.executable, [...plan.arguments_], {
      cwd: plan.workingDirectory,
      env: { ...plan.environment },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const state = await Effect.runPromise(
      Effect.scoped(
        acquirePiRpcConversation(makeProcess(child), plan).pipe(
          Effect.flatMap((conversation) => conversation.getState),
          Effect.timeout("15 seconds"),
        ),
      ),
    );
    expect(state.sessionFile).toBe(sessionFile);
    expect(state.sessionId.length).toBeGreaterThan(0);
    expect(state.sessionId).not.toBe(sessionId);
    expect(state.isStreaming).toBe(false);
    expect(state.autoCompactionEnabled).toBe(false);
    expect(
      existsSync(join(plan.temporaryDirectory, "node-compile-cache")),
    ).toBe(false);
  });
});
