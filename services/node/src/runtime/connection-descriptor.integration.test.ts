import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it as effectIt } from "@effect/vitest";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect, Fiber, FileSystem, Layer, Schedule, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vitest";

import { builtNodeHomeEnvironment } from "../testing/built-node-environment.js";

const BUILT_CLI = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const BUILT_NODE = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const EXACT_NODE = process.execPath;
const MAX_CAPTURE_BYTES = 64 * 1024;

const platformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

type Capture = {
  readonly byteLength: number;
  readonly overflowed: boolean;
  readonly text: string;
};
type CapturedProcess = {
  readonly handle: ChildProcessHandle;
  readonly stderr: Fiber.Fiber<void, unknown>;
  readonly stderrCapture: () => Capture;
  readonly stdout: Fiber.Fiber<void, unknown>;
  readonly stdoutCapture: () => Capture;
};

const environment = (
  root: string,
  owner: "CLI" | "NODE",
): Readonly<Record<string, string>> =>
  Object.fromEntries([
    ["HOME", `${root}/home`],
    ...(owner === "NODE"
      ? Object.entries(builtNodeHomeEnvironment(`${root}/home/.maia`))
      : []),
    ["MAIA_TEST_MODE", "1"],
    [`MAIA_${owner}_TEST_RUNTIME_ROOT`, `${root}/runtime`],
    ["PATH", `${dirname(EXACT_NODE)}:/usr/bin:/bin`],
    ["TMPDIR", `${root}/tmp`],
    ["USERPROFILE", `${root}/home`],
  ]);

const captureStream = (stream: Stream.Stream<Uint8Array, unknown>) =>
  Effect.gen(function* () {
    let byteLength = 0;
    let overflowed = false;
    let text = "";
    const fiber = yield* stream.pipe(
      Stream.decodeText,
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          byteLength += Buffer.byteLength(chunk, "utf8");
          if (byteLength <= MAX_CAPTURE_BYTES) text += chunk;
          else overflowed = true;
        }),
      ),
      Effect.forkScoped,
    );
    return {
      fiber,
      snapshot: (): Capture => ({ byteLength, overflowed, text }),
    };
  });

const startProcess = (
  root: string,
  owner: "CLI" | "NODE",
  arguments_: readonly string[],
) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(EXACT_NODE, arguments_, {
      cwd: `${root}/cwd`,
      detached: true,
      env: environment(root, owner),
      extendEnv: false,
      forceKillAfter: "1 second",
      killSignal: "SIGTERM",
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    });
    const stdout = yield* captureStream(handle.stdout);
    const stderr = yield* captureStream(handle.stderr);
    return {
      handle,
      stderr: stderr.fiber,
      stderrCapture: stderr.snapshot,
      stdout: stdout.fiber,
      stdoutCapture: stdout.snapshot,
    } satisfies CapturedProcess;
  });

const awaitResult = (process: CapturedProcess) =>
  Effect.gen(function* () {
    const code = Number(
      yield* process.handle.exitCode.pipe(Effect.timeout("8 seconds")),
    );
    yield* Fiber.join(process.stdout);
    yield* Fiber.join(process.stderr);
    const stdout = process.stdoutCapture();
    const stderr = process.stderrCapture();
    [stdout, stderr].forEach((capture) => {
      expect(capture.overflowed).toBe(false);
      expect(capture.byteLength).toBeLessThanOrEqual(MAX_CAPTURE_BYTES);
    });
    return { code, stderr: stderr.text, stdout: stdout.text };
  });

const discover = (root: string, profile: string) =>
  Effect.tryPromise({
    catch: (cause) =>
      new Error("Built CLI qualification discovery failed.", { cause }),
    try: (signal) =>
      connectNodeApi({
        profile,
        runtimeRootOverride: `${root}/runtime`,
        signal,
      }),
  });

const runCli = (root: string, profile?: string) =>
  startProcess(root, "CLI", [
    BUILT_CLI,
    ...(profile === undefined ? [] : ["--profile", profile]),
    "status",
    "--json",
  ]).pipe(Effect.flatMap(awaitResult));

const describeBuilt = process.platform === "win32" ? describe.skip : describe;
/**
 * A hang guard: each profile starts the built Node and runs the built CLI
 * three times, 3.6–4.1 s idle; each step keeps its own deadline.
 */
const BUILT_STATUS_TEST_TIMEOUT_MS = 40_000;

describeBuilt.each(["default", "built-cli-secondary"])(
  "built CLI status with ordinary Node profile %s",
  (profile) => {
    effectIt.live(
      "discovers the selected profile and fails closed with a wrong credential or profile",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            expect(process.versions.node).toBe("24.22.1");
            const filesystem = yield* FileSystem.FileSystem;
            const root = yield* filesystem.makeTempDirectoryScoped({
              directory: process.platform === "darwin" ? "/tmp" : undefined,
              prefix: "m-bc-",
            });
            yield* Effect.forEach(
              ["cwd", "home", "runtime", "tmp"],
              (name) =>
                filesystem.makeDirectory(`${root}/${name}`, { mode: 0o700 }),
              { discard: true },
            );

            const node = yield* startProcess(root, "NODE", [
              BUILT_NODE,
              "--desktop",
              "--profile",
              profile,
              "--json",
            ]);
            const connection = yield* discover(root, profile).pipe(
              Effect.retry({ schedule: Schedule.spaced("25 millis") }),
              Effect.timeout("8 seconds"),
              Effect.raceFirst(
                node.handle.exitCode.pipe(
                  Effect.flatMap((code) =>
                    Effect.fail(
                      new Error(
                        `Node exited before discovery (${String(code)}).`,
                      ),
                    ),
                  ),
                ),
              ),
            );
            expect(connection.descriptor.endpoint.origin).toMatch(
              /^http:\/\/127\.0\.0\.1:\d+$/u,
            );
            expect(connection.status).toMatchObject({
              instanceId: connection.descriptor.instanceId,
              lifecycle: "ready",
              profile,
            });

            const selectedProfile = profile === "default" ? undefined : profile;
            const status = yield* runCli(root, selectedProfile);
            expect(status.code).toBe(0);
            expect(status.stderr).toBe("");
            expect(JSON.parse(status.stdout)).toMatchObject({
              ok: true,
              result: {
                instanceId: connection.descriptor.instanceId,
                lifecycle: "ready",
                profile,
              },
            });
            const missing = yield* runCli(root, "built-cli-absent");
            expect(missing.code).toBe(69);
            expect(missing.stdout).toBe("");
            expect(JSON.parse(missing.stderr)).toMatchObject({
              error: { code: "node_unavailable" },
              ok: false,
            });

            const runtimeEntries = yield* filesystem.readDirectory(
              `${root}/runtime`,
            );
            expect(runtimeEntries).toHaveLength(1);
            const runtimeDirectory = `${root}/runtime/${runtimeEntries[0] ?? "missing"}`;
            const credentialPath = `${runtimeDirectory}/auth.token`;
            const descriptorText = yield* filesystem.readFileString(
              `${runtimeDirectory}/connection.json`,
            );
            const credentialText =
              yield* filesystem.readFileString(credentialPath);
            const credential = credentialText.trim();
            const wrongCredential =
              credential === "A".repeat(43) ? "B".repeat(43) : "A".repeat(43);
            expect(descriptorText.includes(credential)).toBe(false);
            yield* filesystem.writeFileString(
              credentialPath,
              `${wrongCredential}\n`,
            );
            const denied = yield* runCli(root, selectedProfile);
            expect(denied.code).toBe(69);
            expect(denied.stdout).toBe("");
            expect(JSON.parse(denied.stderr)).toMatchObject({
              error: { code: "node_unavailable" },
              ok: false,
            });
            yield* filesystem.writeFileString(credentialPath, credentialText);

            expect(
              yield* Effect.tryPromise({
                catch: (cause) =>
                  new Error("Built CLI qualification shutdown failed.", {
                    cause,
                  }),
                try: (signal) =>
                  connection.client.shutdown({
                    messageId: "built_cli_default_shutdown",
                    signal,
                  }),
              }).pipe(Effect.timeout("6 seconds")),
            ).toEqual({ accepted: true, method: "node.shutdown" });
            const nodeResult = yield* awaitResult(node);
            expect(nodeResult.code).toBe(0);

            const publicText = [
              descriptorText,
              status.stdout,
              status.stderr,
              denied.stdout,
              denied.stderr,
              missing.stdout,
              missing.stderr,
              nodeResult.stdout,
              nodeResult.stderr,
              JSON.stringify([
                BUILT_NODE,
                "--desktop",
                "--profile",
                profile,
                "--json",
                BUILT_CLI,
                "status",
                "--json",
              ]),
            ];
            [credential, wrongCredential].forEach((secret) => {
              expect(publicText.some((text) => text.includes(secret))).toBe(
                false,
              );
            });
          }),
        ).pipe(Effect.provide(platformLayer)),
      BUILT_STATUS_TEST_TIMEOUT_MS,
    );
  },
);
