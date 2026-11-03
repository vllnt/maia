import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Turn } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { LaunchDirectory } from "../../runtime/start-directory/index.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../testing/fake-codex-app-server.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import { openCodexConversation } from "./session.js";

const noQueuedTurns: Turn[] = [];
let root = "";
let driver = "";

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-codex-start-")));
  driver = join(root, "driver.mjs");
  await writeFile(driver, FAKE_CODEX_APP_SERVER_SOURCE, { mode: 0o600 });
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A `packages` folder under the root, its identity moved by `skew` to model a swap. */
const packagesDirectory = async (skew: number): Promise<LaunchDirectory> => {
  const path = join(root, "packages");
  await mkdir(path, { recursive: true });
  const info = await stat(path);
  return { dev: info.dev, ino: info.ino + skew, path: await realpath(path) };
};

/** Opens a Codex Session on the fake app-server and returns what the server received. */
const open = async (
  name: string,
  request: ExecutorSessionActivationInput["request"],
  skew: number,
) => {
  const log = join(root, `${name}.log`);
  const startDirectory = await packagesDirectory(skew);
  const run = Effect.scoped(
    openCodexConversation({
      activation: {
        access: "read",
        activationAttemptId: "launching:attempt",
        commandId: "command_codex_session",
        executor: { connectionId: "connection_01", kind: "codex-cli" },
        nodePrivateRoot: join(root, "state"),
        onFailed: () => Effect.void,
        onStarted: () => Effect.void,
        request,
        runtimeDirectory: join(root, "run", "maia", "0".repeat(16)),
        sessionId: "session_codex",
        startDirectory,
        turns: {
          beforeDispatch: () => Effect.void,
          claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
          onCompleted: () => Effect.void,
          onFailed: () => Effect.void,
          onInterrupted: () => Effect.void,
          onStarted: () => Effect.void,
        },
        workingDirectory: root,
        workspaceId: "workspace_codex",
      },
      dependencies: {
        environment: Object.fromEntries([["PATH", "/usr/bin:/bin"]]),
        fileSystem: Effect.runSync(
          FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
        ),
        maiaVersion: "0.0.0",
        manager: makeTestProcessResourceManager().manager,
        readConnection: () =>
          Effect.succeed({
            configRoot: { kind: "maia-managed", path: join(root, "account") },
            connectionId: "connection_01",
            createdAt: "2026-09-29T20:00:00.000Z",
            executor: "codex-cli",
            limitedUntil: JSON.parse("null") as null,
            maxConcurrentSessions: 2,
            name: "codex-work",
            revision: "1",
            schemaVersion: "maia.connection/v1",
            state: "enabled",
            updatedAt: "2026-09-29T20:00:00.000Z",
          }),
        recordLimit: () => Effect.void,
        resolveExecutable: () =>
          Effect.succeed({
            executable: process.execPath,
            prefixArguments: [driver, log, "happy"],
          }),
        sessionCredential: () =>
          Effect.succeed({
            ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
            ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
          }),
      },
    }),
  );
  const result = await Effect.runPromise(Effect.result(run));
  return { log, result, startDirectory };
};

const sent = async (log: string) => {
  const text = await readFile(log, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { method?: string; params?: unknown });
};

describe("Codex start directory", () => {
  it("starts the thread there and keeps the sandbox on the root", async () => {
    const { log, result, startDirectory } = await open(
      "start",
      { kind: "start" },
      0,
    );
    expect(result._tag).toBe("Success");
    const messages = await sent(log);
    const start = messages.find((message) => message.method === "thread/start");
    expect(start?.params).toEqual({ cwd: startDirectory.path });
    const text = await readFile(`${log}.launch`, "utf8");
    const launch = JSON.parse(text) as { argv: string[] };
    expect(launch.argv.join(" ")).toContain('":workspace_roots"={"."="read"}');
  });

  it("resumes the thread there", async () => {
    const { log, startDirectory } = await open(
      "resume",
      {
        kind: "resume",
        runtimeSessionId: "thread_saved",
        runtimeThreadId: "thread_saved",
      },
      0,
    );
    const messages = await sent(log);
    expect(messages.at(-1)).toMatchObject({
      method: "thread/resume",
      params: { cwd: startDirectory.path, threadId: "thread_saved" },
    });
  });

  it("fails closed before it opens a thread when the folder changed", async () => {
    const { log, result } = await open("swap", { kind: "start" }, 1);
    expect(result).toMatchObject({ failure: { code: "path_invalid" } });
    const messages = await sent(log);
    expect(messages.map((message) => message.method)).not.toContain(
      "thread/start",
    );
  });
});
