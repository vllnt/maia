import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { encodeManagedPiWorkerCommand } from "./protocol.js";

const workerEntry = join(dirname(fileURLToPath(import.meta.url)), "main.js");
// A hang guard, not a sleep: the test waits for the worker's own events. A cold
// Pi worker starts in about 1 s on a laptop and took 6.7 s on a loaded CI
// runner, so the guard leaves room for that cold start.
const WORKER_HANG_GUARD_MS = 30_000;
const timeout = <T>(promise: Promise<T>, milliseconds: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("worker deadline expired"));
      }, milliseconds);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
};

void test("delivers a credential to a real worker without files or output leakage", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-worker-credential-"));
  const agentDirectory = join(root, "agent");
  const access = "private-process-access";
  const refresh = "private-process-refresh";
  const accountId = "private-process-account";
  const child = spawn(process.execPath, [workerEntry], {
    cwd: root,
    env: {
      ["LANG"]: "C",
      ["LC_ALL"]: "C",
      ["PATH"]: process.env.PATH ?? "",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let inputError = "";
  child.stdin.on("error", (error) => {
    inputError += String(error);
  });
  let stdout = "";
  let stderr = "";
  let markInitialized: (() => void) | undefined;
  const initialized = new Promise<void>((resolve) => {
    markInitialized = resolve;
  });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
    if (stdout.includes('"type":"initialized"')) markInitialized?.();
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<null | number>((resolve) =>
    child.once("exit", resolve),
  );
  const exitedBeforeInitialization = exited.then((code) => {
    if (!stdout.includes('"type":"initialized"'))
      throw new Error(
        `worker exited with ${String(code)} before initializing: ${stderr}`,
      );
  });
  try {
    child.stdin.write(
      encodeManagedPiWorkerCommand({
        agentDirectory,
        history: [],
        model: "openai-codex/gpt-5.5",
        protocolVersion: 1,
        providerCredential: {
          auth: {
            access,
            accountId,
            expires: Date.now() + 60 * 60 * 1000,
            refresh,
            type: "oauth",
          },
          providerId: "openai-codex",
        },
        requestId: "initialize-process",
        sessionId: "session-process",
        type: "initialize",
        workingDirectory: root,
      }),
    );
    await timeout(
      Promise.race([initialized, exitedBeforeInitialization]),
      WORKER_HANG_GUARD_MS,
    );
    child.stdin.write(
      encodeManagedPiWorkerCommand({
        requestId: "shutdown-process",
        type: "shutdown",
      }),
    );
    child.stdin.end();
    assert.equal(await timeout(exited, WORKER_HANG_GUARD_MS), 0);
    assert.match(stdout, /"type":"initialized"/u);
    assert.match(stdout, /"type":"shutdown.complete"/u);
    const secrets = [access, refresh, accountId];
    assert.equal(
      secrets.some((secret) => stdout.includes(secret)),
      false,
    );
    assert.equal(
      secrets.some((secret) => stderr.includes(secret)),
      false,
    );
    assert.equal(existsSync(join(agentDirectory, "auth.json")), false);
    assert.equal(inputError, "");
  } finally {
    child.kill("SIGKILL");
    await rm(root, { force: true, recursive: true });
  }
});

/**
 * The reader of the worker's output goes away, as when the Node that owns it
 * stops. Node reports the broken pipe both to the write's callback, which
 * fails the write `write_failed`, and as an `error` event on stdout; without
 * a listener the event crashes the worker with an unhandled error. With one,
 * the worker ends through its own failure path: exit code 1, nothing on
 * stderr.
 */
void test("ends through its failure path when its output reader is gone", async () => {
  const child = spawn(process.execPath, [workerEntry], {
    env: { ["PATH"]: process.env.PATH ?? "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  let inputError = "";
  child.stdin.on("error", (error) => {
    inputError += String(error);
  });
  const exited = new Promise<null | number>((resolve) =>
    child.once("exit", resolve),
  );
  try {
    child.stdout.destroy();
    child.stdin.write("not a frame\n");
    child.stdin.write("still not a frame\n");
    child.stdin.end();
    assert.equal(await timeout(exited, WORKER_HANG_GUARD_MS), 1);
    assert.doesNotMatch(stderr, /Unhandled 'error' event|EPIPE/u);
    assert.equal(inputError, "");
  } finally {
    child.kill("SIGKILL");
  }
});
