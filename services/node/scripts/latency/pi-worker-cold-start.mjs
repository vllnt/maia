import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { encodeManagedPiWorkerCommand } from "@maiaos/agent/managed-worker/protocol";
import {
  Clock,
  Console,
  Data,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";

/**
 * Times one cold start of the managed Pi worker the Node launches: process
 * spawn to its `initialized` event, with an offline placeholder credential,
 * then shuts it down. Prints one JSON line for `pnpm metrics --suite node`.
 */

const metric = "agent.worker.cold_start.ms";
const workerEntry = fileURLToPath(
  import.meta.resolve("@maiaos/agent/managed-worker"),
);
// A hang guard, not the measurement: a loaded CI runner took 11.3 s.
const hangGuard = "120 seconds";

class WorkerStartFailure extends Data.TaggedError("WorkerStartFailure") {}

/** @param {string} root */
const initializeCommand = (root) =>
  encodeManagedPiWorkerCommand({
    agentDirectory: join(root, "agent"),
    history: [],
    model: "openai-codex/gpt-5.5",
    protocolVersion: 1,
    providerCredential: {
      auth: {
        access: "benchmark-access",
        accountId: "benchmark-account",
        expires: 4_102_444_800_000,
        refresh: "benchmark-refresh",
        type: "oauth",
      },
      providerId: "openai-codex",
    },
    requestId: "benchmark-initialize",
    sessionId: "benchmark-session",
    type: "initialize",
    workingDirectory: root,
  });

const shutdownCommand = encodeManagedPiWorkerCommand({
  requestId: "benchmark-shutdown",
  type: "shutdown",
});

/** @param {string} root */
const workerProcess = (root) =>
  ChildProcess.make(process.execPath, [workerEntry], {
    cwd: root,
    env: { ["LANG"]: "C", ["LC_ALL"]: "C", ["PATH"]: process.env.PATH ?? "" },
    extendEnv: false,
    forceKillAfter: "1 second",
    stderr: "ignore",
    stdin: "pipe",
    stdout: "pipe",
  });

/** The first worker event that settles the start: initialized or an error. @param {Stream.Stream<Uint8Array, unknown>} stdout */
const firstSettlingEvent = (stdout) =>
  stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter(
      (line) =>
        line.includes('"type":"initialized"') ||
        line.includes('"type":"error"'),
    ),
    Stream.runHead,
  );

const coldStart = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "maia-pi-worker-start-",
  });
  const initialized = yield* Deferred.make();
  const started = yield* Clock.currentTimeMillis;
  const worker = yield* workerProcess(root);
  // Initialize now; shut down once the start settles, which ends stdin.
  yield* Stream.make(initializeCommand(root)).pipe(
    Stream.concat(
      Stream.fromEffect(
        Deferred.await(initialized).pipe(Effect.as(shutdownCommand)),
      ),
    ),
    Stream.encodeText,
    Stream.run(worker.stdin),
    Effect.forkScoped,
  );
  const event = yield* firstSettlingEvent(worker.stdout);
  const settled = yield* Clock.currentTimeMillis;
  yield* Deferred.succeed(initialized, true);
  if (Option.isNone(event) || event.value.includes('"type":"error"'))
    return yield* new WorkerStartFailure({});
  yield* worker.exitCode;
  return settled - started;
});

const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

NodeRuntime.runMain(
  coldStart.pipe(
    Effect.scoped,
    Effect.timeout(hangGuard),
    Effect.flatMap((value) => Console.log(JSON.stringify({ metric, value }))),
    Effect.provide(platform),
  ),
);
