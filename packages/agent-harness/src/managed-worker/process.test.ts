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
const timeout = <T>(promise: Promise<T>, milliseconds: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => {
        reject(new Error("worker deadline expired"));
      }, milliseconds),
    ),
  ]);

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
    await timeout(initialized, 10_000);
    child.stdin.write(
      encodeManagedPiWorkerCommand({
        requestId: "shutdown-process",
        type: "shutdown",
      }),
    );
    child.stdin.end();
    assert.equal(await timeout(exited, 10_000), 0);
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
  } finally {
    child.kill("SIGKILL");
    await rm(root, { force: true, recursive: true });
  }
});
