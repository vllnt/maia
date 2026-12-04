import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection, ProjectInstructions, Turn } from "@maiaos/protocol";
import { Deferred, Effect, FileSystem, Option } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { goalDeliveryFor, type GoalRecord } from "../../goal/index.js";
import { projectInstructionsDeliveryFor } from "../../project-instructions/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../testing/fake-codex-app-server.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";

import { makeCodexExecutorRuntime } from "./executor-runtime.js";
import type { CodexExecutorDependencies } from "./session.js";
import { makeMcpBinDirectory } from "./testing/session-fixture.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

let directory = "";
let driverPath = "";
let mcpBin = "";

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "maia-codex-goal-")));
  driverPath = join(directory, "driver.mjs");
  await writeFile(driverPath, FAKE_CODEX_APP_SERVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
  mcpBin = await makeMcpBinDirectory();
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
  await rm(mcpBin, { force: true, recursive: true });
});

const connection = (root: string): Connection => ({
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

const queuedTurn = (id: string): Turn => ({
  createdAt: "2026-11-22T10:00:00.000Z",
  id,
  input: { text: "review the diff", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_codex",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-11-22T10:00:00.000Z",
});

const goalRecord = (revision: string, text?: string): GoalRecord => ({
  goal:
    text === undefined
      ? undefined
      : {
          budget: Option.getOrNull(Option.none()),
          digest: `sha256:${"a".repeat(64)}`,
          dod: [],
          revision,
          sessionId: "session_codex",
          setAt: "2026-11-22T10:00:00.000Z",
          state: "active",
          text,
        },
  revision,
  sessionId: "session_codex",
});

const activation = (
  root: string,
): Omit<ExecutorSessionActivationInput, "turns"> => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_codex_session",
  executor: { connectionId: "connection_01", kind: "codex-cli" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: { kind: "start" },
  runtimeDirectory: join(root, "run", "maia", "0".repeat(16)),
  sessionId: "session_codex",
  workingDirectory: directory,
  workspaceId: "workspace_codex",
});

/** The fake app-server logs every request it receives, one JSON line each. */
const setup = async () => {
  const root = await mkdtemp(join(directory, "happy-"));
  const log = join(root, "driver.log");
  const dependencies: CodexExecutorDependencies = {
    environment: Object.fromEntries([
      ...Object.entries(process.env),
      ["CODEX_HOME", "/must/not/leak"],
      ["PATH", `${mcpBin}:/usr/bin:/bin`],
    ]),
    fileSystem,
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    readConnection: () => Effect.succeed(connection(root)),
    recordLimit: () => Effect.void,
    resolveExecutable: () =>
      Effect.succeed({
        executable: process.execPath,
        prefixArguments: [driverPath, log, "happy"],
      }),
    sessionCredential: () =>
      Effect.succeed({
        credentialFile: "/state/session-credentials/session/credential",
        origin: "http://127.0.0.1:41999",
      }),
  };
  return { dependencies, log, root };
};

const received = async (log: string) => {
  const text = await readFile(log, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { method?: string; params?: unknown });
};

/**
 * Runs one queued turn per entry through the Codex runtime. Each entry is the
 * goal the Session holds when the runtime claims its turn. Returns the text of
 * each `turn/start` the app-server received.
 */
const turnTextsWith = async (
  goals: readonly (GoalRecord | undefined)[],
  instructions?: ProjectInstructions,
) => {
  const { dependencies, log, root } = await setup();
  const pending = goals.map((record, index) => ({
    record,
    turn: queuedTurn(`turn_${String(index + 1)}`),
  }));
  let current: GoalRecord | undefined;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const finished = yield* Deferred.make<true>();
        const runtime = yield* makeCodexExecutorRuntime(dependencies);
        yield* runtime.activateSession({
          ...activation(root),
          turnContext: [
            {
              name: "project-instructions",
              read: (delivered) =>
                Effect.sync(() =>
                  projectInstructionsDeliveryFor(instructions, delivered),
                ),
            },
            {
              name: "goal",
              read: (delivered) =>
                Effect.sync(() => goalDeliveryFor(current, delivered)),
            },
          ],
          turns: {
            beforeDispatch: () => Effect.void,
            claimNext: () =>
              Effect.suspend(() => {
                const next = pending.shift();
                if (next === undefined)
                  return Deferred.succeed(finished, true).pipe(Effect.as(next));
                current = next.record;
                return Effect.succeed(next.turn);
              }),
            onCompleted: () => Effect.void,
            onFailed: () => Effect.void,
            onInterrupted: () => Effect.void,
            onStarted: () => Effect.void,
          },
        });
        yield* Deferred.await(finished).pipe(Effect.timeout("10 seconds"));
      }),
    ),
  );
  const messages = await received(log);
  return messages
    .filter((message) => message.method === "turn/start")
    .map(
      (message) =>
        (message.params as { input: { text: string }[] }).input[0]?.text,
    );
};

describe("goal delivery to a Codex activation", () => {
  it("hands the app-server the goal with the first turn, then only a changed revision, then one cleared block", async () => {
    const texts = await turnTextsWith([
      goalRecord("1", "Ship the slice."),
      goalRecord("1", "Ship the slice."),
      goalRecord("2", "Ship the slice and its docs."),
      goalRecord("3"),
      goalRecord("3"),
    ]);
    expect(texts).toEqual([
      '<maia-goal revision="1">\nShip the slice.\n</maia-goal>\n\nreview the diff',
      "review the diff",
      '<maia-goal revision="2">\nShip the slice and its docs.\n</maia-goal>\n\nreview the diff',
      '<maia-goal revision="3" cleared="true"></maia-goal>\n\nreview the diff',
      "review the diff",
    ]);
  });

  it("leaves the turn text unchanged for a Session that never had a goal", async () => {
    expect(await turnTextsWith([undefined, undefined])).toEqual([
      "review the diff",
      "review the diff",
    ]);
  });
});

describe("Project instructions delivery to a Codex activation", () => {
  it("hands the app-server the Project instructions ahead of the goal with the first turn, and neither again", async () => {
    const texts = await turnTextsWith(
      [goalRecord("1", "Ship the slice."), goalRecord("1", "Ship the slice.")],
      {
        digest: `sha256:${"b".repeat(64)}`,
        projectId: "project_01",
        revision: "1",
        text: "Run the tests.",
        updatedAt: "2026-11-23T10:00:00.000Z",
      },
    );
    expect(texts).toEqual([
      '<maia-project-instructions project="project_01" revision="1">\nRun the tests.\n</maia-project-instructions>\n\n<maia-goal revision="1">\nShip the slice.\n</maia-goal>\n\nreview the diff',
      "review the diff",
    ]);
  });
});
