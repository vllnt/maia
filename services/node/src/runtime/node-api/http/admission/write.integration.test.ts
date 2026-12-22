import { createConnection } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it as effectIt } from "@effect/vitest";
import {
  MAIA_PROTOCOL_VERSION,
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
  Schedule,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import { expect, vi } from "vitest";

import { builtNodeHomeEnvironment } from "../../../../testing/built-node-environment.js";
import { NODE_API_MAX_CONNECTIONS } from "../../index.js";

const BUILT_NODE = fileURLToPath(
  new URL("../../../../../dist/bin/maia-node.mjs", import.meta.url),
);
const EXACT_NODE = process.execPath;
const PROFILE = "disconnect-integration";
const MAX_CAPTURE_BYTES = 64 * 1024;
const MAX_REQUEST_BYTES = 4 * 1024;
const DISCONNECT_REQUESTS = 32;

vi.setConfig({ testTimeout: 15_000 });

const platformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

type Capture = {
  readonly escapedTransportFailure: boolean;
  readonly overflowed: boolean;
  readonly text: string;
};

type RunningNode = {
  readonly credential: string;
  readonly exit: Fiber.Fiber<
    Effect.Success<ChildProcessHandle["exitCode"]>,
    unknown
  >;
  readonly handle: ChildProcessHandle;
  readonly ready: NodeApiReadyRecord;
  readonly root: string;
  readonly stderr: Fiber.Fiber<void, unknown>;
  readonly stderrCapture: () => Capture;
  readonly stdout: Fiber.Fiber<void, unknown>;
  readonly stdoutCapture: () => Capture;
};

const escapedTransportFailure = (text: string): boolean =>
  /uncaughtException|unhandledRejection|UnhandledPromiseRejection|\bEPIPE\b|\bECONNRESET\b/u.test(
    text,
  );

const captureStream = (
  stream: Stream.Stream<Uint8Array, unknown>,
  onText?: (text: string) => void,
) =>
  Effect.gen(function* () {
    let foundEscapedTransportFailure = false;
    let overflowed = false;
    let text = "";
    const fiber = yield* stream.pipe(
      Stream.decodeText,
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          foundEscapedTransportFailure ||= escapedTransportFailure(
            `${text.slice(-128)}${chunk}`,
          );
          const next = Buffer.from(`${text}${chunk}`, "utf8");
          overflowed ||= next.byteLength > MAX_CAPTURE_BYTES;
          text = next
            .subarray(Math.max(0, next.byteLength - MAX_CAPTURE_BYTES))
            .toString("utf8");
          onText?.(chunk);
        }),
      ),
      Effect.forkScoped,
    );
    return {
      fiber,
      snapshot: (): Capture => ({
        escapedTransportFailure: foundEscapedTransportFailure,
        overflowed,
        text,
      }),
    };
  });

const startNode = (root: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: PROFILE,
      runtimeRootOverride: root,
    });
    const readiness = yield* Deferred.make<NodeApiReadyRecord, Error>();
    let pendingStdout = "";
    const handle = yield* ChildProcess.make(
      EXACT_NODE,
      [BUILT_NODE, "--desktop", "--profile", PROFILE, "--json"],
      {
        cwd: root,
        detached: true,
        env: Object.fromEntries([
          ["HOME", root],
          ...Object.entries(builtNodeHomeEnvironment(`${root}/.maia`, root)),
          ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"],
          ["MAIA_TEST_MODE", "1"],
          ["PATH", `${dirname(EXACT_NODE)}:/usr/bin:/bin`],
          ["TMPDIR", root],
          ["USERPROFILE", root],
        ]),
        extendEnv: false,
        forceKillAfter: "1 second",
        killSignal: "SIGTERM",
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      },
    );
    const exit = yield* handle.exitCode.pipe(Effect.forkScoped);
    const stdout = yield* captureStream(handle.stdout, (chunk) => {
      pendingStdout += chunk;
      if (Buffer.byteLength(pendingStdout, "utf8") > MAX_CAPTURE_BYTES) {
        pendingStdout = "";
        Deferred.doneUnsafe(
          readiness,
          Effect.fail(new Error("Node readiness output exceeded its cap.")),
        );
        return;
      }
      const lines = pendingStdout.split("\n");
      pendingStdout = lines.pop() ?? "";
      lines
        .filter((line) => line.includes('"maia.node-api.ready"'))
        .slice(0, 1)
        .forEach((line) => {
          Deferred.doneUnsafe(
            readiness,
            Effect.try({
              catch: () => new Error("Node readiness was invalid."),
              try: () => nodeApiReadyRecordSchema.parse(JSON.parse(line)),
            }),
          );
        });
    });
    const stderr = yield* captureStream(handle.stderr);
    const ready = yield* Deferred.await(readiness).pipe(
      Effect.raceFirst(
        Fiber.join(exit).pipe(
          Effect.flatMap((code) =>
            Effect.fail(
              new Error(
                `Node exited with ${String(code)} before readiness: ${stderr.snapshot().text}`,
              ),
            ),
          ),
        ),
      ),
      Effect.timeout("8 seconds"),
    );
    const credential = (yield* filesystem.readFileString(
      location.credentialPath,
    )).trim();
    return {
      credential,
      exit,
      handle,
      ready,
      root,
      stderr: stderr.fiber,
      stderrCapture: stderr.snapshot,
      stdout: stdout.fiber,
      stdoutCapture: stdout.snapshot,
    } satisfies RunningNode;
  });

const statusRequest = (node: RunningNode, index: number): string => {
  const body = JSON.stringify({
    kind: "request",
    messageId: `http_disconnect_status_${String(index).padStart(2, "0")}`,
    payload: { method: "node.status", parameters: {} },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });
  const origin = new URL(node.ready.endpoint.origin);
  const request = [
    `POST ${node.ready.endpoint.operationPath} HTTP/1.1`,
    `Host: ${origin.host}`,
    `Authorization: Bearer ${node.credential}`,
    "Content-Type: application/json",
    `Content-Length: ${String(Buffer.byteLength(body))}`,
    "Connection: close",
    "",
    body,
  ].join("\r\n");
  expect(Buffer.byteLength(request)).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
  return request;
};

const isExpectedDisconnect = (error: Error): boolean =>
  "code" in error && ["ECONNRESET", "EPIPE"].includes(String(error.code));

const disconnectAfterWrite = (node: RunningNode, index: number) =>
  Effect.gen(function* () {
    const completed = yield* Deferred.make<boolean, Error>();
    const origin = new URL(node.ready.endpoint.origin);
    const request = statusRequest(node, index);
    yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        const socket = createConnection({
          host: origin.hostname,
          port: Number(origin.port),
        });
        socket.setNoDelay(true);
        socket.once("connect", () => {
          socket.write(request, (error) => {
            if (error instanceof Error) {
              Deferred.doneUnsafe(
                completed,
                isExpectedDisconnect(error)
                  ? Effect.succeed(true)
                  : Effect.fail(error),
              );
              return;
            }
            socket.resetAndDestroy();
          });
        });
        socket.once("error", (error) => {
          Deferred.doneUnsafe(
            completed,
            isExpectedDisconnect(error)
              ? Effect.succeed(true)
              : Effect.fail(error),
          );
        });
        socket.once("close", () => {
          Deferred.doneUnsafe(completed, Effect.succeed(true));
        });
        return socket;
      }),
      () => Deferred.await(completed).pipe(Effect.timeout("2 seconds")),
      (socket) =>
        Effect.sync(() => {
          socket.destroy();
        }),
    );
  });

const disconnectResponsePeers = (node: RunningNode) =>
  Effect.forEach(
    Array.from({ length: DISCONNECT_REQUESTS }, (_, index) => index),
    (index) => disconnectAfterWrite(node, index),
    { concurrency: 8, discard: true },
  );

const sdkCall = <TValue>(
  label: string,
  run: (signal: AbortSignal) => Promise<TValue>,
) =>
  Effect.tryPromise({
    catch: (cause) => new Error(`${label} failed.`, { cause }),
    try: run,
  }).pipe(Effect.timeout("6 seconds"));

const discover = (node: RunningNode) =>
  sdkCall("Node API discovery", (signal) =>
    connectNodeApi({
      profile: PROFILE,
      runtimeRootOverride: node.root,
      signal,
    }),
  );

const isSaturated = (error: unknown): boolean =>
  error instanceof Error &&
  (error.cause as undefined | { readonly code?: string })?.code === "saturated";

/** The Node refuses a request past its connection limit until the barrage lets go; retry that refusal for up to 5 s. */
const discoverPastSaturation = (node: RunningNode) =>
  discover(node).pipe(
    Effect.retry({
      schedule: Schedule.spaced("25 millis"),
      while: isSaturated,
    }),
    Effect.timeout("5 seconds"),
  );

type HeldSocket = ReturnType<typeof createConnection>;

/** Sends half a request and waits, interruptibly, until the Node admits it with 100 Continue. */
const awaitAdmission = (node: RunningNode, socket: HeldSocket) =>
  Effect.callback<HeldSocket, Error>((resume) => {
    const failWith = (message: string) => () => {
      resume(Effect.fail(new Error(message)));
    };
    const onClose = failWith("The held connection closed before admission.");
    const onError = (error: Error) => {
      resume(Effect.fail(error));
    };
    const onData = (data: Buffer) => {
      resume(
        String(data).startsWith("HTTP/1.1 100 Continue")
          ? Effect.succeed(socket)
          : Effect.fail(new Error("The Node did not admit the held request.")),
      );
    };
    const origin = new URL(node.ready.endpoint.origin);
    const send = () => {
      socket.write(
        `POST ${node.ready.endpoint.operationPath} HTTP/1.1\r\nHost: ${origin.host}\r\nAuthorization: Bearer ${node.credential}\r\nContent-Type: application/json\r\nContent-Length: 100\r\nExpect: 100-continue\r\n\r\n`,
      );
    };
    socket.once("close", onClose);
    socket.once("error", onError);
    socket.once("data", onData);
    if (socket.connecting) socket.once("connect", send);
    else send();
    return Effect.sync(() => {
      socket.off("close", onClose);
      socket.off("error", onError);
      socket.off("data", onData);
      socket.off("connect", send);
    });
  }).pipe(Effect.timeout("5 seconds"));

/** Opens connections that keep their permit until released. The socket joins the scope before any wait, so an interrupt or a close cannot leak it. */
const holdConnectionPermits = (node: RunningNode, count: number) =>
  Effect.forEach(
    Array.from({ length: count }),
    () =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const origin = new URL(node.ready.endpoint.origin);
          return createConnection({
            host: origin.hostname,
            port: Number(origin.port),
          });
        }),
        (socket) =>
          Effect.sync(() => {
            socket.destroy();
          }),
      ).pipe(Effect.tap((socket) => awaitAdmission(node, socket))),
    { concurrency: "unbounded" },
  );

const expectBoundedCleanOutput = (node: RunningNode): void => {
  const stdout = node.stdoutCapture();
  const stderr = node.stderrCapture();
  expect(Buffer.byteLength(stdout.text)).toBeLessThanOrEqual(MAX_CAPTURE_BYTES);
  expect(Buffer.byteLength(stderr.text)).toBeLessThanOrEqual(MAX_CAPTURE_BYTES);
  expect(stderr.escapedTransportFailure).toBe(false);
  expect(stdout.text).not.toContain(node.credential);
  expect(stderr.text).not.toContain(node.credential);
};

effectIt.live(
  "keeps the built Node API alive when HTTP response peers disconnect in flight",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        expect(process.versions.node).toBe("24.22.1");
        const filesystem = yield* FileSystem.FileSystem;
        const root = yield* filesystem.makeTempDirectoryScoped({
          directory: process.platform === "darwin" ? "/tmp" : undefined,
          prefix: "m-nd-",
        });
        const node = yield* startNode(root);
        expect(node.ready).toMatchObject({
          endpoint: {
            origin: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u),
            transport: "http-websocket",
          },
          profile: PROFILE,
        });

        yield* disconnectResponsePeers(node);
        expect(node.exit.pollUnsafe()).toBeUndefined();
        expectBoundedCleanOutput(node);

        // The barrage may still hold the connection permits, which the Node refuses as saturated.
        const connection = yield* discoverPastSaturation(node);
        expect(connection.status).toMatchObject({
          instanceId: node.ready.instanceId,
          lifecycle: "ready",
          profile: PROFILE,
        });
        expect(connection.status.hostHealth).toBeUndefined();
        expect(
          yield* sdkCall("Node API status", (signal) =>
            connection.client.status({
              hostHealth: true,
              messageId: "http_disconnect_proof_status",
              signal,
            }),
          ),
        ).toMatchObject({
          hostHealth: { observedAt: expect.any(String) },
          instanceId: node.ready.instanceId,
          lifecycle: "ready",
          profile: PROFILE,
        });
        expectBoundedCleanOutput(node);

        expect(
          yield* sdkCall("Node API shutdown", (signal) =>
            connection.client.shutdown({
              messageId: "http_disconnect_shutdown",
              signal,
            }),
          ),
        ).toEqual({ accepted: true, method: "node.shutdown" });
        expect(Number(yield* Fiber.join(node.exit))).toBe(0);
        yield* Fiber.join(node.stdout);
        yield* Fiber.join(node.stderr);
        expectBoundedCleanOutput(node);
      }),
    ).pipe(Effect.timeout("12 seconds"), Effect.provide(platformLayer)),
);

effectIt.live(
  "discovers a built Node that refuses at its connection limit once the held connections release",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const filesystem = yield* FileSystem.FileSystem;
        const root = yield* filesystem.makeTempDirectoryScoped({
          directory: process.platform === "darwin" ? "/tmp" : undefined,
          prefix: "m-ns-",
        });
        const node = yield* startNode(root);
        const held = yield* holdConnectionPermits(
          node,
          NODE_API_MAX_CONNECTIONS,
        );
        // At the limit the Node refuses with 429 before it runs anything: a retryable saturation.
        const refused = yield* Effect.flip(discover(node));
        expect(isSaturated(refused)).toBe(true);
        yield* Effect.forkChild(
          Effect.sleep("100 millis").pipe(
            Effect.andThen(
              Effect.sync(() => {
                held.forEach((socket) => socket.destroy());
              }),
            ),
          ),
        );
        const connection = yield* discoverPastSaturation(node);
        expect(connection.status).toMatchObject({
          instanceId: node.ready.instanceId,
          lifecycle: "ready",
        });
        expect(node.exit.pollUnsafe()).toBeUndefined();
        expectBoundedCleanOutput(node);
        yield* sdkCall("Node API shutdown", (signal) =>
          connection.client.shutdown({
            messageId: "saturation_shutdown",
            signal,
          }),
        );
        expect(Number(yield* Fiber.join(node.exit))).toBe(0);
      }),
    ).pipe(Effect.timeout("12 seconds"), Effect.provide(platformLayer)),
);
