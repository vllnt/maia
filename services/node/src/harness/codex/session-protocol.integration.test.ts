import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../testing/fake-codex-app-server.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import { openCodexConversation } from "./session.js";
import { makeMcpBinDirectory } from "./testing/session-fixture.js";

let root = "";
let driver = "";
let mcpBin = "";

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-codex-posture-")));
  driver = join(root, "driver.mjs");
  await writeFile(driver, FAKE_CODEX_APP_SERVER_SOURCE, { mode: 0o600 });
  mcpBin = await makeMcpBinDirectory();
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
  await rm(mcpBin, { force: true, recursive: true });
});

/** Opens a sandboxed Codex Session on a fake app-server that reports a posture. */
const open = (
  mode: string,
  request: ExecutorSessionActivationInput["request"],
) =>
  Effect.runPromise(
    Effect.result(
      Effect.scoped(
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
            runtimeDirectory: join(root, "run"),
            sessionId: "session_codex",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () => Effect.undefined,
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: root,
            workspaceId: "workspace_codex",
          },
          dependencies: {
            environment: Object.fromEntries([
              ["PATH", `${mcpBin}:/usr/bin:/bin`],
            ]),
            fileSystem: Effect.runSync(
              FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
            ),
            maiaVersion: "0.0.0",
            manager: makeTestProcessResourceManager().manager,
            readConnection: () =>
              Effect.succeed({
                configRoot: {
                  kind: "maia-managed",
                  path: join(root, "account"),
                },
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
                prefixArguments: [driver, join(root, `${mode}.log`), mode],
              }),
            sessionCredential: () =>
              Effect.succeed({
                credentialFile: "/state/session-credentials/session/credential",
                origin: "http://127.0.0.1:41999",
              }),
          },
        }),
      ),
    ),
  );

const resume = {
  kind: "resume",
  runtimeSessionId: "thread_01",
  runtimeThreadId: "thread_01",
} as const;

describe("Codex opening a thread outside its sandbox", () => {
  it.each([
    ["dangerFullAccess", "unconfined-thread"],
    ["externalSandbox", "external-thread"],
    ["a sandbox type Maia does not know", "future-thread"],
  ])(
    "fails a sandboxed start or resume that reports %s",
    async (_posture, mode) => {
      const started = await open(mode, { kind: "start" });
      const resumed = await open(mode, resume);
      expect([started, resumed]).toEqual([
        expect.objectContaining({
          failure: expect.objectContaining({
            code: "frame_invalid",
            message: expect.stringContaining("without its sandbox") as string,
          }) as unknown,
        }),
        expect.objectContaining({
          failure: expect.objectContaining({
            code: "frame_invalid",
            message: expect.stringContaining("without its sandbox") as string,
          }) as unknown,
        }),
      ]);
    },
  );

  it("opens a sandboxed thread that reports its sandbox", async () => {
    const started = await open("happy", { kind: "start" });
    const resumed = await open("happy", resume);
    expect([started._tag, resumed._tag]).toEqual(["Success", "Success"]);
  });
});
