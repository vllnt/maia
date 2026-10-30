import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection, Turn } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../testing/fake-codex-app-server.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";
import { WORKER_MCP_SERVER } from "../worker-mcp/index.js";

import { openCodexConversation } from "./session.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);
const noQueuedTurns: Turn[] = [];
let binDirectory = "";
let directory = "";

beforeAll(async () => {
  binDirectory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-orchestrator-bin-")),
  );
  await symlink(
    fileURLToPath(
      new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
    ),
    join(binDirectory, "maia"),
  );
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-orchestrator-")),
  );
  await writeFile(join(directory, "driver.mjs"), FAKE_CODEX_APP_SERVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
});

afterAll(async () => {
  await rm(binDirectory, { force: true, recursive: true });
  await rm(directory, { force: true, recursive: true });
});

const connection = (): Connection => ({
  configRoot: { kind: "maia-managed", path: join(directory, "account") },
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
});

/** Opens a read-access Session on the fake app-server in `mode`, with the worker Skill. */
const open = (
  name: string,
  mode: string,
  role?: ExecutorSessionActivationInput["role"],
) =>
  Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: {
          access: "read",
          activationAttemptId: "launching:attempt",
          commandId: "command_codex_session",
          executor: { connectionId: "connection_01", kind: "codex-cli" },
          nodePrivateRoot: join(directory, name),
          onFailed: () => Effect.void,
          onStarted: () => Effect.void,
          request: { kind: "start" },
          ...(role === undefined ? {} : { role }),
          sessionId: "session_codex",
          turns: {
            beforeDispatch: () => Effect.void,
            claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
            onCompleted: () => Effect.void,
            onFailed: () => Effect.void,
            onInterrupted: () => Effect.void,
            onStarted: () => Effect.void,
          },
          workingDirectory: directory,
          workspaceId: "workspace_codex",
        },
        dependencies: {
          environment: {
            ["PATH"]: `${binDirectory}:/usr/bin:/bin`,
          },
          fileSystem,
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          readConnection: () => Effect.succeed(connection()),
          recordLimit: () => Effect.void,
          resolveExecutable: () =>
            Effect.succeed({
              executable: process.execPath,
              prefixArguments: [
                join(directory, "driver.mjs"),
                join(directory, `${name}.log`),
                mode,
              ],
            }),
          sessionCredential: () =>
            Effect.succeed({
              ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
              ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
            }),
        },
        preparation: {
          skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
        },
      }),
    ),
  );

/** The app-server arguments of a read-access launch that got the worker Skill. */
const launchArguments = async (
  name: string,
  role?: ExecutorSessionActivationInput["role"],
): Promise<string[]> => {
  await open(name, "mcp-worker", role);
  const log = join(directory, `${name}.log.launch`);
  return (JSON.parse(await readFile(log, "utf8")) as { argv: string[] }).argv;
};

it("gives a read-only orchestrator the worker MCP and Skill, and a read-only worker neither", async () => {
  const [orchestrator, worker] = await Promise.all([
    launchArguments("orchestrator", "orchestrator"),
    launchArguments("worker"),
  ]);
  const server = `mcp_servers.${WORKER_MCP_SERVER}=`;
  expect(orchestrator.find((value) => value.startsWith(server))).toContain(
    ',"mcp","--worker"]',
  );
  expect(orchestrator).toContain('default_permissions="maia-read"');
  expect(orchestrator).toContain(
    `developer_instructions=${JSON.stringify(MAIA_WORKER_SKILL.instructions)}`,
  );
  expect(worker.join(" ")).not.toContain(server);
  expect(worker.join(" ")).not.toContain("developer_instructions=");
});

it("says how the app-server ended when it exits before it answers", async () => {
  await expect(open("exit", "exit-at-start")).rejects.toMatchObject({
    code: "transport_failed",
    message: "The Codex app-server process is unavailable (exit code 3).",
  });
});
