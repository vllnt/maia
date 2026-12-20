import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import {
  nodeApiConnectionDescriptorSchema,
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import {
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import { builtNodeHomeEnvironment } from "../../testing/built-node-environment.js";

export const PROFILES = [
  "built-isolation-alpha",
  "built-isolation-beta",
] as const;
export const EXACT_NODE = process.execPath;
const MAX_CAPTURE_BYTES = 64 * 1024;
const MAX_OBSERVABILITY_BYTES = 4 * 1024 * 1024;
export const BUILT_NODE = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);

export const platformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

type ProfileName = (typeof PROFILES)[number];
type Capture = {
  readonly byteLength: number;
  readonly overflowed: boolean;
  readonly text: string;
};

type ProfileFixture = {
  readonly connection: Awaited<ReturnType<typeof connectNodeApi>>;
  readonly credential: string;
  readonly credentialText: string;
  readonly descriptor: ReturnType<
    typeof nodeApiConnectionDescriptorSchema.parse
  >;
  readonly descriptorText: string;
  readonly handle: ChildProcessHandle;
  readonly location: ReturnType<typeof resolveCurrentLocalNodeProfileLocation>;
  readonly observabilityPath: string;
  readonly profile: ProfileName;
  readonly ready: NodeApiReadyRecord;
  readonly stderr: Fiber.Fiber<void, unknown>;
  readonly stderrCapture: () => Capture;
  readonly stdout: Fiber.Fiber<void, unknown>;
  readonly stdoutCapture: () => Capture;
};

export const call = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({
    catch: (cause) =>
      new Error("Built profile-isolation SDK call failed.", { cause }),
    try: run,
  }).pipe(Effect.timeout("6 seconds"));

const captureStream = (
  stream: Stream.Stream<Uint8Array, unknown>,
  onText?: (text: string) => void,
) =>
  Effect.gen(function* () {
    let byteLength = 0;
    let overflowed = false;
    let text = "";
    const fiber = yield* stream.pipe(
      Stream.decodeText,
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          const bytes = Buffer.byteLength(chunk, "utf8");
          byteLength += bytes;
          if (byteLength <= MAX_CAPTURE_BYTES) text += chunk;
          else overflowed = true;
          onText?.(chunk);
        }),
      ),
      Effect.forkScoped,
    );
    return {
      fiber,
      snapshot: (): Capture => ({ byteLength, overflowed, text }),
    };
  });

/** How every built Node of these tests runs: a temporary home and nothing ambient. */
export const builtNodeOptions = (root: string) =>
  ({
    cwd: root,
    detached: true,
    env: Object.fromEntries([
      ["HOME", root],
      ...Object.entries(builtNodeHomeEnvironment(`${root}/.maia`, root)),
      ["MAIA_TEST_MODE", "1"],
      ["PATH", `${dirname(EXACT_NODE)}:/usr/bin:/bin`],
      ["TMPDIR", root],
      ["USERPROFILE", root],
    ]),
    extendEnv: false,
    forceKillAfter: "1 second",
    killSignal: "SIGTERM",
    stdin: "ignore",
  }) as const;

/** Settles `readiness` with the readiness record one stdout line holds. */
const settleReady = (
  profile: ProfileName,
  readiness: Deferred.Deferred<NodeApiReadyRecord, Error>,
  line: string,
) => {
  Deferred.doneUnsafe(
    readiness,
    Effect.try({
      catch: () => new Error(`${profile} readiness was invalid.`),
      try: () => nodeApiReadyRecordSchema.parse(JSON.parse(line)),
    }),
  );
};

/**
 * The stdout reader that settles `readiness` with the first readiness line,
 * or fails it once the output before that line passes its cap.
 */
const watchReadiness = (
  profile: ProfileName,
  readiness: Deferred.Deferred<NodeApiReadyRecord, Error>,
) => {
  let pendingStdout = "";
  return (chunk: string) => {
    pendingStdout += chunk;
    if (Buffer.byteLength(pendingStdout, "utf8") > MAX_CAPTURE_BYTES) {
      pendingStdout = "";
      Deferred.doneUnsafe(
        readiness,
        Effect.fail(new Error(`${profile} readiness output exceeded its cap.`)),
      );
      return;
    }
    const lines = pendingStdout.split("\n");
    pendingStdout = lines.pop() ?? "";
    lines
      .filter((line) => line.includes('"maia.node-api.ready"'))
      .slice(0, 1)
      .forEach((line) => {
        settleReady(profile, readiness, line);
      });
  };
};

/** The built Node's start of `profile` with `--json`, its output piped. */
const spawnProfile = (root: string, profile: ProfileName) =>
  ChildProcess.make(
    EXACT_NODE,
    [BUILT_NODE, "--desktop", "--profile", profile, "--json"],
    {
      ...builtNodeOptions(root),
      stderr: "pipe",
      stdout: "pipe",
    },
  );

/** Captures the process's stdout, watching it for readiness, then its stderr. */
const captureOutput = (
  handle: ChildProcessHandle,
  profile: ProfileName,
  readiness: Deferred.Deferred<NodeApiReadyRecord, Error>,
) =>
  Effect.gen(function* () {
    const stdout = yield* captureStream(
      handle.stdout,
      watchReadiness(profile, readiness),
    );
    const stderr = yield* captureStream(handle.stderr);
    return {
      stderr: stderr.fiber,
      stderrCapture: stderr.snapshot,
      stdout: stdout.fiber,
      stdoutCapture: stdout.snapshot,
    };
  });

/** The readiness record, or a failure when the process exits first or takes over 8 s. */
const awaitReady = (
  profile: ProfileName,
  readiness: Deferred.Deferred<NodeApiReadyRecord, Error>,
  handle: ChildProcessHandle,
) =>
  Deferred.await(readiness).pipe(
    Effect.raceFirst(
      handle.exitCode.pipe(
        Effect.flatMap((code) =>
          Effect.fail(
            new Error(
              `${profile} exited with ${String(code)} before readiness.`,
            ),
          ),
        ),
      ),
    ),
    Effect.timeout("8 seconds"),
  );

/** The connection descriptor and credential the started Node published. */
const readPublished = (
  location: ReturnType<typeof resolveCurrentLocalNodeProfileLocation>,
) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const descriptorText = yield* filesystem.readFileString(
      location.connectionDescriptorPath,
    );
    const descriptor = nodeApiConnectionDescriptorSchema.parse(
      JSON.parse(descriptorText),
    );
    const credentialText = yield* filesystem.readFileString(
      location.credentialPath,
    );
    const credential = credentialText.trim();
    return { credential, credentialText, descriptor, descriptorText };
  });

export const startProfile = (root: string, profile: ProfileName) =>
  Effect.gen(function* () {
    const location = resolveCurrentLocalNodeProfileLocation({
      profile,
      runtimeRootOverride: root,
    });
    const readiness = yield* Deferred.make<NodeApiReadyRecord, Error>();
    const handle = yield* spawnProfile(root, profile);
    const output = yield* captureOutput(handle, profile, readiness);
    const ready = yield* awaitReady(profile, readiness, handle);
    const published = yield* readPublished(location);
    const connection = yield* call((signal) =>
      connectNodeApi({ profile, runtimeRootOverride: root, signal }),
    );
    return {
      ...output,
      ...published,
      connection,
      handle,
      location,
      observabilityPath: join(location.runtimeDirectory, "events.ndjson"),
      profile,
      ready,
    } satisfies ProfileFixture;
  });

export const readLock = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const entries = yield* filesystem.readDirectory(fixture.location.lockPath);
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    if (entry === undefined) throw new Error("Profile lock owner is missing.");
    return yield* filesystem.readFileString(
      join(fixture.location.lockPath, entry),
    );
  });

export const fileIdentity = (path: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const bytes = yield* filesystem.readFile(path);
    const metadata = yield* filesystem.stat(path);
    return {
      device: metadata.dev,
      digest: createHash("sha256").update(bytes).digest("hex"),
      inode: Option.getOrThrow(metadata.ino),
      size: metadata.size,
    };
  });

export const readObservability = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const bytes = yield* filesystem.readFile(fixture.observabilityPath);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThan(MAX_OBSERVABILITY_BYTES);
    const text = Buffer.from(bytes).toString("utf8");
    expect(text.endsWith("\n")).toBe(true);
    const records = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      records.some(
        (record) =>
          record.recordType === "trace" &&
          record.name === "maia.node.runtime" &&
          record.outcome === "success",
      ),
    ).toBe(true);
    expect(text).toContain(fixture.profile);
    return { bytes, text };
  });

export const awaitExit = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    expect(
      Number(yield* fixture.handle.exitCode.pipe(Effect.timeout("8 seconds"))),
    ).toBe(0);
    yield* Fiber.join(fixture.stdout);
    yield* Fiber.join(fixture.stderr);
    [fixture.stdoutCapture(), fixture.stderrCapture()].forEach((capture) => {
      expect(capture.overflowed).toBe(false);
      expect(capture.byteLength).toBeLessThanOrEqual(MAX_CAPTURE_BYTES);
    });
  });

export const expectEphemeraRemoved = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(
      [
        fixture.location.connectionDescriptorPath,
        fixture.location.controlEndpointAddress,
        fixture.location.credentialPath,
        fixture.location.endpointAddress,
        fixture.location.lockPath,
      ],
      (path) =>
        filesystem.exists(path).pipe(
          Effect.map((exists) => {
            expect(exists).toBe(false);
          }),
        ),
      { discard: true },
    );
  });
