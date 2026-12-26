import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Connection } from "@maiaos/protocol";
import {
  Effect,
  FileSystem,
  Metric,
  Schedule,
  Schema,
  type Scope,
} from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../../application/index.js";
import { makeClaudeExecutorRegistration } from "../../harness/claude/index.js";
import { makeCodexExecutorRegistration } from "../../harness/codex/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { interactionTestPlatform } from "../binaries/index.js";
import { workspaceWorkerCli } from "../executor-node/index.js";
import { startFakeExecutorNode } from "../executor-node/index.js";
import { makeFakeExecutorRuntimes } from "../executors/index.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../fake-runtimes/index.js";
import { fakeClaudeQuery, STREAMED_CHUNKS } from "../fake-runtimes/index.js";

import {
  readNodeDatabase,
  sessionTurns,
  setUpWorkspace,
  startSessionOn,
} from "./restart-session.js";

/** The harnesses a restart scenario runs: each streams a long answer from a stand-in. */
export type StreamingHarness = "claude-code" | "codex-cli";

const connection = (
  connectionId: string,
  root: string,
  executor: StreamingHarness,
): Connection => ({
  configRoot: { kind: "maia-managed", path: join(root, "account") },
  connectionId,
  createdAt: "2026-10-03T00:00:00.000Z",
  executor,
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: executor === "codex-cli" ? "codex-1" : "claude-1",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-03T00:00:00.000Z",
});

type CodexInput = Parameters<typeof makeCodexExecutorRegistration>[0];

type CodexHost = Pick<CodexInput, "fileSystem" | "manager">;

/** The real Codex adapter's input, whose executable is the fake app server in its streaming mode. */
const streamingCodexInput =
  (root: string, host: CodexHost) =>
  (services: Parameters<MakeExecutorRuntimes>[1]): CodexInput => ({
    ...host,
    approvals: services.approvals,
    environment: process.env,
    maiaVersion: "0.0.0",
    readConnection: (connectionId) =>
      Effect.succeed(connection(connectionId, root, "codex-cli")),
    recordLimit: () => Effect.void,
    resolveExecutable: () =>
      Effect.succeed({
        executable: process.execPath,
        prefixArguments: [
          join(root, "codex.mjs"),
          join(root, "codex.log"),
          "stream",
        ],
      }),
    sessionCredential: services.sessionCredential,
    workerCli: workspaceWorkerCli(),
  });

/** The fake executors, with the real Codex adapter over the streaming fake app server. */
const streamingCodex = (
  root: string,
  host: CodexHost,
): MakeExecutorRuntimes => {
  const options = streamingCodexInput(root, host);
  return (admission, services) =>
    Effect.gen(function* () {
      const codex = yield* makeCodexExecutorRegistration(options(services), {
        admission,
        ...(services.streams === undefined
          ? {}
          : { streams: services.streams }),
      });
      const fakes = yield* makeFakeExecutorRuntimes(admission, services);
      return fakes.map((registration) =>
        registration.id === "codex-cli" ? codex : registration,
      );
    });
};

/**
 * The fake executors, with the real Claude adapter over a stand-in Agent SDK
 * whose Claude streams its answer and logs each message it takes.
 */
const streamingClaude =
  (root: string, manager: CodexHost["manager"]): MakeExecutorRuntimes =>
  (admission, services) =>
    Effect.gen(function* () {
      const claude = yield* makeClaudeExecutorRegistration(
        {
          approvals: services.approvals,
          environment: process.env,
          maiaVersion: "0.0.0",
          manager,
          query: fakeClaudeQuery(join(root, "claude.log")),
          readConnection: (connectionId) =>
            Effect.succeed(connection(connectionId, root, "claude-code")),
          recordLimit: () => Effect.void,
          resolveExecutable: () =>
            Effect.succeed({ executable: join(root, "claude") }),
          sessionCredential: services.sessionCredential,
          workerCli: workspaceWorkerCli(),
        },
        {
          admission,
          ...(services.streams === undefined
            ? {}
            : { streams: services.streams }),
        },
      );
      const fakes = yield* makeFakeExecutorRuntimes(admission, services);
      return fakes.map((registration) =>
        registration.id === "claude-code" ? claude : registration,
      );
    });

/** One whole Node over the real process host, whose harness streams from its stand-in. */
const startNode = (root: string, harness: StreamingHarness) =>
  Effect.gen(function* () {
    const { manager, processes } = makeTestProcessResourceManager();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        processes.forEach((child) => child.kill("SIGKILL"));
      }),
    );
    const fileSystem = yield* FileSystem.FileSystem;
    yield* startFakeExecutorNode(
      root,
      harness === "codex-cli"
        ? streamingCodex(root, { fileSystem, manager })
        : streamingClaude(root, manager),
    );
  });

/** The stand-in a harness launches: Codex's fake app server, or an idle process the Claude stand-in owns. */
const writeStandIn = (root: string, harness: StreamingHarness) =>
  Effect.promise(() =>
    harness === "codex-cli"
      ? writeFile(join(root, "codex.mjs"), FAKE_CODEX_APP_SERVER_SOURCE)
      : writeFile(
          join(root, "claude"),
          `#!/bin/sh\nexec '${process.execPath}' -e 'process.stdin.resume()'\n`,
          { encoding: "utf8", mode: 0o700 },
        ),
  );

const lines = (path: string) =>
  Effect.promise(() =>
    readFile(path, "utf8").then(
      (text) => text.split("\n").filter((line) => line !== ""),
      () => [],
    ),
  );

const decodeStreamRecord = Schema.decodeUnknownSync(
  Schema.Struct({
    item: Schema.optional(
      Schema.Struct({ text: Schema.optional(Schema.String) }),
    ),
    resumed: Schema.optional(Schema.String),
    status: Schema.optional(Schema.String),
    turnId: Schema.String,
    type: Schema.String,
  }),
);

const streamRecords = (root: string) =>
  readNodeDatabase(root, (database) =>
    database
      .prepare(
        "SELECT record_json AS recordJson FROM session_stream_records ORDER BY sequence",
      )
      .all()
      .map((row) => decodeStreamRecord(JSON.parse(String(row.recordJson)))),
  );

const decodeResumed = Schema.decodeUnknownSync(
  Schema.Struct({ resumed: Schema.optional(Schema.String) }),
);

const sessionEvents = (root: string) =>
  readNodeDatabase(root, (database) =>
    database
      .prepare(
        `SELECT event_type AS eventType, payload_json AS payload FROM domain_events
         WHERE aggregate_type = 'session' AND event_type LIKE 'turn.%'
         ORDER BY global_sequence`,
      )
      .all()
      .map((row) => ({
        eventType: String(row.eventType),
        resumed: decodeResumed(JSON.parse(String(row.payload))).resumed,
      })),
  );

const until = <TError>(
  check: Effect.Effect<boolean, TError>,
  attempts: number,
) =>
  check.pipe(
    Effect.flatMap((holds) => (holds ? Effect.void : Effect.fail("not yet"))),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: attempts }),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

/** Starts a Node whose harness streams a long answer, and stops it while the turn streams. */
const stopWhileStreaming = (
  root: string,
  harness: StreamingHarness,
  log: string,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root, harness);
      const workspaceId = yield* setUpWorkspace(root);
      yield* startSessionOn(harness)(
        root,
        workspaceId,
        "Stream a long answer.",
      );
      expect(
        yield* until(
          Effect.map(
            lines(`${log}.emitted`),
            (all) => all.length >= STREAMED_CHUNKS,
          ),
          120,
        ),
      ).toBe(true);
    }),
  );

/** Starts the Node again and waits until every turn settled. */
const startUntilSettled = (root: string, harness: StreamingHarness) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root, harness);
      yield* until(
        Effect.map(sessionTurns(root), (turns) =>
          turns.every(({ state }) =>
            ["completed", "failed", "outcome-unknown"].includes(state),
          ),
        ),
        120,
      );
    }),
  );

/**
 * Starts a Node whose harness streams a long answer, stops the Node while
 * the turn streams, and starts it again until the turn settles. Answers the
 * turns, their events and journal, and every request the harness got: each
 * line Codex read, or each message the Claude stand-in took.
 */
export const restartWhileStreaming = (harness: StreamingHarness) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const root = yield* filesystem.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix: "maia-turn-restart-",
    });
    yield* writeStandIn(root, harness);
    const log = join(
      root,
      harness === "codex-cli" ? "codex.log" : "claude.log",
    );
    yield* stopWhileStreaming(root, harness, log);
    yield* startUntilSettled(root, harness);
    return {
      events: yield* sessionEvents(root),
      requests: yield* lines(log),
      stream: yield* streamRecords(root),
      turns: yield* sessionTurns(root),
    };
  });

/** The process ID of the stand-in Codex the Node launched last. */
const lastAgentPid = (log: string) =>
  Effect.map(lines(`${log}.pids`), (pids) => Number(pids.at(-1)));

const SETTLED = new Set(["completed", "failed", "outcome-unknown"]);

/** Kills the stand-in Codex with SIGKILL once its turn streams, and waits until the turn settles. */
const killAgentOnceStreaming = (root: string, log: string) =>
  Effect.gen(function* () {
    expect(
      yield* until(
        Effect.map(lines(`${log}.emitted`), (all) => all.length >= 10),
        120,
      ),
    ).toBe(true);
    process.kill(yield* lastAgentPid(log), "SIGKILL");
    expect(
      yield* until(
        Effect.map(sessionTurns(root), (turns) =>
          turns.every(({ state }) => SETTLED.has(state)),
        ),
        240,
      ),
    ).toBe(true);
  });

/**
 * Starts a Node whose Codex streams a long answer, kills the Codex process
 * with SIGKILL while the turn streams, and keeps the Node running until the
 * turn settles. Answers what {@link restartWhileStreaming} answers.
 */
export const killAgentWhileStreaming = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "maia-agent-kill-",
  });
  yield* writeStandIn(root, "codex-cli");
  const log = join(root, "codex.log");
  yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startNode(root, "codex-cli");
      const workspaceId = yield* setUpWorkspace(root);
      yield* startSessionOn("codex-cli")(
        root,
        workspaceId,
        "Stream a long answer.",
      );
      yield* killAgentOnceStreaming(root, log);
    }),
  );
  return {
    events: yield* sessionEvents(root),
    requests: yield* lines(log),
    stream: yield* streamRecords(root),
    turns: yield* sessionTurns(root),
  };
});

/** What a restart scenario left: turns, their events and journal, and the harness requests. */
export type RestartResult = Effect.Success<
  ReturnType<typeof restartWhileStreaming>
>;

/** Runs a restart scenario on the real platform, with its own scope. */
export const runRestart = <TValue, TError>(
  effect: Effect.Effect<
    TValue,
    TError,
    ChildProcessSpawner | FileSystem.FileSystem | Scope.Scope
  >,
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(interactionTestPlatform),
    Effect.provideService(Metric.MetricRegistry, new Map()),
  );

export const RESTART_TIMEOUT_MILLISECONDS = 180_000;
