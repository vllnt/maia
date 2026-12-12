import { isGatewayKeyEnvironment } from "@maiaos/protocol";
import {
  Config,
  Effect,
  type FileSystem,
  Option,
  Redacted,
  Stream,
} from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { KeychainFailure, makeKeychainSecretStore } from "./keychain.js";
import {
  type KeychainMarker,
  readSecretStoreMarker,
  type SecretStoreMarker,
  type SystemdCredsMarker,
} from "./marker.js";
import {
  gatewayKeyRef,
  type SecretRef,
  type SecretStoreService,
} from "./service.js";
import { makeSystemdCredsSecretStore } from "./systemd-creds.js";
import {
  ToolFailure,
  type ToolProblem,
  type ToolReply,
  type ToolRun,
} from "./tool-runner.js";

/**
 * The same bounds the Node's runner sets: a deadline, and stdout and stderr
 * together under a cap. Neither output ever reaches an error.
 */
const DEADLINE_MILLISECONDS = 10_000;
const MAXIMUM_OUTPUT_BYTES = 16 * 1024;

/** The two tools a profile's managed store runs, each with its one read argument list. */
const SECURITY = {
  arguments_: ["-i"],
  executable: "/usr/bin/security",
} as const;
const DECRYPT = {
  arguments_: ["--user", "--name=maia.secret.v1", "decrypt", "-", "-"],
  executable: "/usr/bin/systemd-creds",
} as const;

/** Which host each managed backend needs. */
const HOST_OF = {
  keychain: { name: "macOS", platform: "darwin" },
  ["systemd-creds"]: { name: "Linux", platform: "linux" },
} as const;

/** A gateway key: one line of 8 to 4096 printable characters, the rule of the Node's own reads. */
const KEY_PATTERN = /^[!-~]{8,4096}$/u;

const invalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const fail = (problem: ToolProblem): ToolFailure =>
  new ToolFailure({ problem });

type Collected = { readonly stdout: Uint8Array[]; readonly totalBytes: number };
type Chunk = { readonly bytes: Uint8Array; readonly retain: boolean };

/** Adds one chunk, keeping stdout and dropping stderr, and fails past the cap. */
const addChunk = (
  collected: Collected,
  { bytes, retain }: Chunk,
): Effect.Effect<Collected, ToolFailure> => {
  const totalBytes = collected.totalBytes + bytes.byteLength;
  if (totalBytes > MAXIMUM_OUTPUT_BYTES)
    return Effect.fail(fail("output_limit"));
  return Effect.succeed({
    stdout: retain ? [...collected.stdout, bytes] : collected.stdout,
    totalBytes,
  });
};

/** Keeps stdout, drops stderr, and fails once both together pass the cap. */
const collectOutput = (handle: {
  readonly stderr: Stream.Stream<Uint8Array, unknown>;
  readonly stdout: Stream.Stream<Uint8Array, unknown>;
}): Effect.Effect<Buffer, ToolFailure> =>
  Stream.merge(
    handle.stdout.pipe(Stream.map((bytes) => ({ bytes, retain: true }))),
    handle.stderr.pipe(Stream.map((bytes) => ({ bytes, retain: false }))),
  ).pipe(
    Stream.mapError(() => fail("host_failed")),
    Stream.runFoldEffect(
      (): Collected => ({ stdout: [], totalBytes: 0 }),
      addChunk,
    ),
    Effect.map(({ stdout }) => Buffer.concat(stdout)),
  );

type Tool = typeof DECRYPT | typeof SECURITY;

/** The tool's process: no shell, an empty environment and working directory `/`. */
const spawnTool = (tool: Tool, input: Uint8Array) =>
  ChildProcess.make(tool.executable, [...tool.arguments_], {
    cwd: "/",
    env: {},
    extendEnv: false,
    forceKillAfter: "1 second",
    stderr: "pipe",
    stdin: Stream.make(input),
    stdout: "pipe",
  }).pipe(Effect.mapError(() => fail("tool_unavailable")));

/**
 * Runs one tool with its fixed argument list, the input written to stdin and
 * then closed, under a deadline and an output cap. Closing the scope ends
 * the process on success, failure and interruption alike.
 */
const runTool = (
  tool: Tool,
  input: Uint8Array,
): Effect.Effect<ToolReply, ToolFailure, ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawnTool(tool, input);
      const [stdout, status] = yield* Effect.all(
        [
          collectOutput(handle),
          handle.exitStatus.pipe(Effect.mapError(() => fail("host_failed"))),
        ],
        { concurrency: "unbounded" },
      );
      return status._tag === "Exited"
        ? { exitCode: Number(status.code), stdout }
        : yield* Effect.fail(fail("host_failed"));
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: DEADLINE_MILLISECONDS,
      orElse: () => Effect.fail(fail("timeout")),
    }),
  );

/** `put` refuses: this store reads a profile and never changes it. */
const readOnly = (
  store: Pick<SecretStoreService, "get" | "maximumBytes">,
): SecretStoreService => ({
  get: store.get,
  holdsNamedSecrets: false,
  maximumBytes: store.maximumBytes,
  put: () =>
    Effect.fail(
      invalid("This secret store is read-only and never stores a secret."),
    ),
});

type Runner = (
  tool: Tool,
  input: Uint8Array,
) => Effect.Effect<ToolReply, ToolFailure>;

/** The Keychain store a marker names, sending each command to `security -i`. */
const openKeychain = (marker: KeychainMarker, run: Runner) =>
  makeKeychainSecretStore({
    keychainPath: marker.keychainPath,
    run: (command) =>
      run(SECURITY, Buffer.from(command, "utf8")).pipe(
        Effect.map(({ exitCode, stdout }) => ({
          exitCode,
          stdout: stdout.toString("utf8"),
        })),
        Effect.mapError(({ problem }) => new KeychainFailure({ problem })),
      ),
    storeId: marker.storeId,
  });

/** The systemd-creds store a marker names, opened as is and allowed to decrypt alone. */
const openCredentials = (marker: SystemdCredsMarker, run: Runner) => {
  const decryptOnly: ToolRun = (invocation) =>
    invocation.arguments_.join(" ") === DECRYPT.arguments_.join(" ")
      ? run(DECRYPT, invocation.input)
      : Effect.fail(fail("tool_unavailable"));
  return makeSystemdCredsSecretStore({
    directory: marker.directory,
    intent: "open",
    run: decryptOnly,
    storeId: marker.storeId,
  });
};

/** The managed store a marker names, opened for reads on the host it needs. */
const openManaged = (
  marker: SecretStoreMarker,
  platform: NodeJS.Platform,
): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  ChildProcessSpawner | FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const host = HOST_OF[marker.backend];
    if (platform !== host.platform)
      return yield* Effect.fail(
        invalid(
          `This profile's managed secret store needs ${host.name}, which this host is not.`,
        ),
      );
    const spawner = yield* ChildProcessSpawner;
    const run: Runner = (tool, input) =>
      runTool(tool, input).pipe(
        Effect.provideService(ChildProcessSpawner, spawner),
      );
    return marker.backend === "keychain"
      ? yield* openKeychain(marker, run)
      : yield* openCredentials(marker, run);
  });

/**
 * A profile's secret store opened for reads alone, for a process beside the
 * Node such as the model proxy. It reads the profile's `secret-store.json`
 * and never creates it, a store directory or a keychain item. No marker means
 * owner-private files, `local`; a marker opens its Keychain or systemd-creds
 * store on the one host that has it and fails closed anywhere else. A managed
 * store runs its read tool and no other: `security -i` or `systemd-creds decrypt`.
 */
export const openReadOnlyProfileSecretStore = (input: {
  readonly local: SecretStoreService;
  readonly platform: NodeJS.Platform;
  readonly stateDirectory: string;
}): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  ChildProcessSpawner | FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  readSecretStoreMarker(input.stateDirectory).pipe(
    Effect.flatMap((marker) =>
      Option.isSome(marker)
        ? openManaged(marker.value, input.platform)
        : Effect.succeed(input.local),
    ),
    Effect.map(readOnly),
  );

/** Reads the variable now: one trimmed line of printable characters, or a refusal that never echoes it. */
const readEnvironmentKey = (environment: string) =>
  Config.Redacted(environment).pipe(
    Effect.map((value) => Redacted.value(value).trim()),
    Effect.filterOrFail((text) => KEY_PATTERN.test(text)),
    Effect.mapBoth({
      onFailure: () =>
        invalid(
          `The environment variable ${environment} does not hold one line of 8 to 4096 printable characters.`,
        ),
      onSuccess: (text) => Redacted.make(text),
    }),
  );

const sameRef = (left: SecretRef, right: SecretRef): boolean =>
  left.scope === right.scope &&
  left.id === right.id &&
  left.name === right.name;

/**
 * A gateway Connection's key referenced by an environment variable
 * (`gateway.keyEnv`), read for reads alone. The name must be one Maia
 * reserves for gateway keys. Each `get` reads the variable again, so the
 * store keeps no copy; a missing or malformed value fails closed and is never echoed.
 */
export const makeGatewayEnvironmentSecretStore = (
  connectionId: string,
  environment: string,
): Effect.Effect<SecretStoreService, NodeRuntimeError> => {
  if (!isGatewayKeyEnvironment(environment))
    return Effect.fail(
      invalid(
        "A gateway key variable is MAIA_GATEWAY_API_KEY or MAIA_GATEWAY_API_KEY_<SUFFIX> in upper-case letters and digits.",
      ),
    );
  const expected = gatewayKeyRef(connectionId);
  return Effect.succeed(
    readOnly({
      get: (ref) =>
        sameRef(ref, expected)
          ? readEnvironmentKey(environment)
          : Effect.fail(
              invalid("This store holds one gateway Connection's key."),
            ),
      maximumBytes: 4096,
    }),
  );
};
