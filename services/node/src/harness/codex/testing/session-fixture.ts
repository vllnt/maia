import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection, Turn } from "@maiaos/protocol";
import { Effect, FileSystem, Schedule } from "effect";
import { afterAll, beforeAll, expect } from "vitest";

import { makeTestProcessResourceManager } from "../../../runtime/process/resource/index.js";
import { workspaceWorkerCli } from "../../../testing/executor-node/index.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../../testing/fake-codex-app-server.js";
import type {
  ConversationPromptRun,
  ExecutorSessionActivationInput,
} from "../../conversation/index.js";
import { forbiddenGatewayProxy } from "../../testing/gateway-proxy.js";
import type { CodexExecutorDependencies } from "../session/index.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

const DRIVER_FILE = "driver.mjs";

/** The credential file a fixture Session's worker MCP entry names; the fake Codex never reads it. */
export const CREDENTIAL_FILE =
  "/state/session-credentials/session_codex/credential";

/**
 * The folder every Session of a test file runs in and keeps its drivers and
 * logs under. It exists once `useSessionFixture` has registered its hooks and
 * the file's tests start; importers read it as a live binding.
 */
export let directory = "";

/** The path of a driver file `useSessionFixture` wrote into `directory`. */
export const driverPath = (file: string): string => join(directory, file);

/**
 * Creates the fixture folders and the fake app-server driver before the
 * file's tests and removes them after. `drivers` adds stand-ins of the file's
 * own, by file name.
 */
export const useSessionFixture = (
  drivers: Readonly<Record<string, string>> = {},
): void => {
  beforeAll(async () => {
    directory = await realpath(
      await mkdtemp(join(tmpdir(), "maia-codex-session-")),
    );
    await Promise.all(
      Object.entries({
        [DRIVER_FILE]: FAKE_CODEX_APP_SERVER_SOURCE,
        ...drivers,
      }).map(([file, source]) =>
        writeFile(driverPath(file), source, { encoding: "utf8", mode: 0o600 }),
      ),
    );
  });

  afterAll(async () => {
    await rm(directory, { force: true, recursive: true });
  });
};

export const connection = (root: string): Connection => ({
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
});

const noQueuedTurns: Turn[] = [];

export const received = async (log: string) => {
  const text = await readFile(log, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { method?: string; params?: unknown });
};

/** Waits until the fake app-server logged a request with this method. */
export const receivedMethods = (log: string) =>
  received(log).then((messages) => messages.map((message) => message.method));

/**
 * Waits until the fake app-server logged a request with this method. Run it
 * while the Session is still open: closing it ends the fake, and a request
 * still in its input is never logged.
 */
export const loggedRequest = (log: string, method: string) =>
  Effect.tryPromise(() => received(log)).pipe(
    Effect.flatMap((messages) =>
      messages.some((message) => message.method === method)
        ? Effect.void
        : Effect.fail(`no ${method} logged`),
    ),
    Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 500 }),
    Effect.orDie,
  );

/** Resolves to the failure code of a settled turn, or "settled" on success. */
export const settledCode = (run: ConversationPromptRun) =>
  Effect.result(run.settled).pipe(
    Effect.map((result) =>
      result._tag === "Failure" ? result.failure.code : "settled",
    ),
  );

export const activation = (
  root: string,
  resume?: ExecutorSessionActivationInput["request"],
  effort?: "ultra",
): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_codex_session",
  executor: {
    connectionId: "connection_01",
    kind: "codex-cli",
    ...(effort === undefined ? {} : { effort }),
  },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: resume ?? { kind: "start" },
  runtimeDirectory: join(root, "run", "maia", "0".repeat(16)),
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
});

export type Harness = {
  readonly limits: { connectionId: string; limitedUntil: string }[];
  readonly log: string;
  readonly root: string;
};

const SESSION_CREDENTIAL = {
  credentialFile: CREDENTIAL_FILE,
  origin: "http://127.0.0.1:41999",
};

export const setup = async (mode: string, driverFile = DRIVER_FILE) => {
  const root = await mkdtemp(join(directory, `${mode}-`));
  const harness: Harness = { limits: [], log: join(root, "driver.log"), root };
  const dependencies: CodexExecutorDependencies = {
    environment: Object.fromEntries([
      ...Object.entries(process.env),
      ["CODEX_HOME", "/must/not/leak"],
      ["PATH", "/usr/bin:/bin"],
    ]),
    fileSystem,
    gatewayProxy: forbiddenGatewayProxy,
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    readConnection: () => Effect.succeed(connection(root)),
    recordLimit: (input) =>
      Effect.sync(() => {
        harness.limits.push({ ...input });
      }),
    resolveExecutable: () =>
      Effect.succeed({
        executable: process.execPath,
        prefixArguments: [driverPath(driverFile), harness.log, mode],
      }),
    sessionCredential: () => Effect.succeed(SESSION_CREDENTIAL),
    workerCli: workspaceWorkerCli(),
  };
  return { dependencies, harness };
};

/** The error a turn failed with; a settled turn fails the test. */
export const failureOf = (run: ConversationPromptRun) =>
  Effect.flip(
    run.settled.pipe(
      Effect.flatMap(() => Effect.die(new Error("The turn settled."))),
    ),
  );

/** Waits until the fake app-server received a request of `method`. */
export const untilReceived = (log: string, method: string) =>
  Effect.promise(() =>
    expect.poll(() => receivedMethods(log)).toContain(method),
  );
