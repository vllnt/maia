import { Crypto, Effect, Stream } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ManagedProcessExit,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../runtime/process/resource/contract/index.js";

import {
  KeychainFailure,
  type KeychainProblem,
  type KeychainReply,
  type KeychainRun,
  makeKeychainSecretStore,
} from "./keychain.js";
import type { SecretStoreMarker } from "./marker.js";
import type { SecretStoreService } from "./service.js";

/** The one helper the secret store runs; the process manager admits this path for the secret-store owner. */
const SECURITY_TOOL = "/usr/bin/security";
const DEADLINE_MILLISECONDS = 10_000;
const MAXIMUM_OUTPUT_BYTES = 16 * 1024;
const MAXIMUM_INPUT_BYTES = 8 * 1024;

const launchRequest = (commandId: string): ProcessResourceLaunchRequest => ({
  arguments_: ["-i"],
  environment: {},
  executable: SECURITY_TOOL,
  limits: {
    maximumCpuTimeMilliseconds: DEADLINE_MILLISECONDS,
    maximumMemoryBytes: 256 * 1024 * 1024,
    maximumProcessCount: 4,
    maximumWallTimeMilliseconds: DEADLINE_MILLISECONDS,
  },
  owner: { commandId, kind: "secret-store" },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: MAXIMUM_INPUT_BYTES,
    maximumPendingInputBytes: MAXIMUM_INPUT_BYTES,
    maximumPendingOutputBytes: 4 * MAXIMUM_OUTPUT_BYTES,
  },
  workingDirectory: "/",
});

const fail = (problem: KeychainProblem): KeychainFailure =>
  new KeychainFailure({ problem });

const newCommandId = (crypto: Crypto.Crypto) =>
  crypto.randomUUIDv4.pipe(
    Effect.map((identity) => `secret_store_${identity}`),
    Effect.mapError(() => fail("tool_unavailable")),
  );

type Collected = { readonly stdout: Buffer[]; readonly totalBytes: number };

/**
 * A host that cannot buffer the output fails the stream as `saturated` before
 * the byte count in `collectOutput` sees it, so that failure is the same flood.
 */
const outputFailure = (
  error: KeychainFailure | NodeRuntimeError,
): KeychainFailure =>
  error instanceof KeychainFailure
    ? error
    : fail(error.code === "saturated" ? "output_limit" : "host_failed");

/** Keeps stdout, drops stderr, and fails once both together pass the cap. */
const collectOutput = (
  process_: ManagedOrdinaryProcess,
): Effect.Effect<Buffer, KeychainFailure> =>
  Stream.merge(
    process_.standardOutput.pipe(
      Stream.map((bytes) => ({ bytes, retain: true })),
    ),
    process_.standardError.pipe(
      Stream.map((bytes) => ({ bytes, retain: false })),
    ),
  ).pipe(
    Stream.runFoldEffect(
      (): Collected => ({ stdout: [], totalBytes: 0 }),
      (collected, { bytes, retain }) => {
        const totalBytes = collected.totalBytes + bytes.byteLength;
        if (totalBytes > MAXIMUM_OUTPUT_BYTES)
          return Effect.fail(fail("output_limit"));
        return Effect.succeed({
          stdout: retain
            ? [...collected.stdout, Buffer.from(bytes)]
            : collected.stdout,
          totalBytes,
        });
      },
    ),
    Effect.mapError(outputFailure),
    Effect.map(({ stdout }) => Buffer.concat(stdout)),
  );

const exitCodeOf = (exit: ManagedProcessExit): number | undefined =>
  exit.state === "exited" && exit.signal === null && exit.code !== null
    ? exit.code
    : undefined;

/** Writes the command, closes stdin, then reads the answer and waits for a clean exit. */
const settle = (
  process_: ManagedOrdinaryProcess,
  command: string,
): Effect.Effect<KeychainReply, KeychainFailure> =>
  Effect.gen(function* () {
    const input = process_.standardInput;
    if (input === undefined) return yield* Effect.fail(fail("host_failed"));
    yield* input.write(Buffer.from(command, "utf8"));
    yield* input.close;
    const stdout = yield* collectOutput(process_);
    const exit = yield* process_.exit;
    const cleanup = yield* process_.terminate;
    const exitCode = exitCodeOf(exit);
    if (exitCode === undefined || cleanup.state !== "clean")
      return yield* Effect.fail(fail("host_failed"));
    return { exitCode, stdout: stdout.toString("utf8") };
  }).pipe(
    Effect.mapError((error) =>
      error instanceof KeychainFailure ? error : fail("host_failed"),
    ),
  );

const runScoped = (
  manager: ProcessResourceManagerService,
  crypto: Crypto.Crypto,
  command: string,
): Effect.Effect<KeychainReply, KeychainFailure> =>
  Effect.scoped(
    Effect.gen(function* () {
      const commandId = yield* newCommandId(crypto);
      const process_ = yield* manager
        .spawn(launchRequest(commandId))
        .pipe(Effect.mapError(() => fail("tool_unavailable")));
      if (process_.control !== "process")
        return yield* Effect.fail(fail("tool_unavailable"));
      yield* Effect.addFinalizer(() => Effect.ignore(process_.terminate));
      return yield* settle(process_, command);
    }),
  );

/**
 * Runs `security -i` for the Keychain store through the Node's process
 * manager: a fixed argument list and an empty environment, no shell, one
 * command written to stdin and then closed, a deadline, and bounded output.
 * Neither stdout nor stderr reaches an error. The scope ends the tool's
 * process tree when the call finishes, fails or gets cancelled. The caller
 * supplies the random source that names each launch.
 */
export const makeKeychainRunner = (
  manager: ProcessResourceManagerService,
): Effect.Effect<KeychainRun, never, Crypto.Crypto> =>
  Crypto.Crypto.pipe(
    Effect.map(
      (crypto): KeychainRun =>
        (command) =>
          runScoped(manager, crypto, command).pipe(
            Effect.timeoutOrElse({
              duration: DEADLINE_MILLISECONDS,
              orElse: () => Effect.fail(fail("timeout")),
            }),
          ),
    ),
  );

/**
 * The managed store a marker names. It reaches the Keychain through the
 * Node's process manager and nowhere else, and the runner stays behind this
 * one factory.
 */
export const keychainStoreFor =
  (manager: ProcessResourceManagerService) =>
  (
    marker: SecretStoreMarker,
  ): Effect.Effect<SecretStoreService, NodeRuntimeError, Crypto.Crypto> =>
    makeKeychainRunner(manager).pipe(
      Effect.flatMap((run) =>
        makeKeychainSecretStore({
          keychainPath: marker.keychainPath,
          run,
          storeId: marker.storeId,
        }),
      ),
    );
