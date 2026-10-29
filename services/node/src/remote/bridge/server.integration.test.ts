import { it } from "@effect/vitest";
import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { createLocalNodeClient, MaiaClientError } from "@maiaos/sdk";
import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Effect, Exit, type PlatformError, Scope, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { platformLayer } from "../testing/host.js";
import {
  BRIDGE_TEST_PROFILE,
  builtNodeCommand,
  makeNodeRoot,
  removeNodeRoot,
  startBridgeTestNode,
} from "../testing/node.js";

import { BRIDGE_EXIT_PROTOCOL, BRIDGE_EXIT_UNAVAILABLE } from "./server.js";

let root: string;
let nodeScope: Scope.Closeable;

beforeAll(async () => {
  root = await makeNodeRoot();
  nodeScope = await Effect.runPromise(Scope.make());
  await Effect.runPromise(
    startBridgeTestNode(root).pipe(
      Scope.provide(nodeScope),
      Effect.provide(platformLayer),
    ),
  );
}, 30_000);

afterAll(async () => {
  await Effect.runPromise(Scope.close(nodeScope, Exit.void));
  await removeNodeRoot(root);
});

const spawnBridge = (profile: string) =>
  Effect.flatMap(ChildProcessSpawner, (spawner) =>
    spawner.spawn(builtNodeCommand(root, ["bridge", "--profile", profile])),
  );

/** A write that meets a reader that has already closed its end. */
const isClosedPipe = (error: PlatformError.PlatformError): boolean => {
  const { cause } = error.reason;
  return cause instanceof Error && "code" in cause && cause.code === "EPIPE";
};

const call = <TValue>(run: (signal: AbortSignal) => Promise<TValue>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });

const live = <TValue, TError>(
  name: string,
  effect: () => Effect.Effect<
    TValue,
    TError,
    ChildProcessSpawner | Scope.Scope
  >,
) => {
  it.live(
    name,
    () => effect().pipe(Effect.scoped, Effect.provide(platformLayer)),
    60_000,
  );
};

describe("SSH stdio bridge against a real Node", () => {
  live("carries node.status, a read and a replayed mutation", () =>
    Effect.gen(function* () {
      const bridge = yield* openNodeBridge(
        yield* spawnBridge(BRIDGE_TEST_PROFILE),
      );
      expect(bridge.hello.status).toMatchObject({
        lifecycle: "ready",
        profile: BRIDGE_TEST_PROFILE,
      });
      const client = createLocalNodeClient(bridge.transport);
      const status = yield* call((signal) =>
        client.status({ messageId: "bridge_status_1", signal }),
      );
      expect(status.instanceId).toBe(bridge.hello.status.instanceId);
      const parameters = {
        commandId: "bridge_lease_1",
        purpose: "bridge-test",
      };
      const first = yield* call((signal) =>
        client.acquirePortLease(parameters, {
          messageId: "bridge_lease_a",
          signal,
        }),
      );
      const replay = yield* call((signal) =>
        client.acquirePortLease(parameters, {
          messageId: "bridge_lease_b",
          signal,
        }),
      );
      expect(replay.lease.leaseId).toBe(first.lease.leaseId);
      const leases = yield* call((signal) =>
        client.listPortLeases(
          { limit: 10 },
          { messageId: "bridge_list_1", signal },
        ),
      );
      expect(leases.items.map((item) => item.lease.leaseId)).toContain(
        first.lease.leaseId,
      );
    }),
  );

  live(
    "marks a coordinator's request, so the Node refuses it every operation but the coordinator tools; an unmarked request stays the operator's",
    () =>
      Effect.gen(function* () {
        const bridge = yield* openNodeBridge(
          yield* spawnBridge(BRIDGE_TEST_PROFILE),
        );
        const refused = yield* bridge.coordinator
          .listRemoteNodes({}, { messageId: "bridge_coordinator_remote" })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({ remoteError: { code: "role_denied" } });
        const leases = yield* bridge.coordinator.listPortLeases(
          { limit: 10 },
          { messageId: "bridge_coordinator_leases" },
        );
        expect(leases.method).toBe("port.lease.list");
        const nodes = yield* bridge.client.listRemoteNodes(
          {},
          { messageId: "bridge_operator_remote" },
        );
        expect(nodes.method).toBe("node.remote.list");
      }),
  );

  live("answers concurrent requests by correlation", () =>
    Effect.gen(function* () {
      const bridge = yield* openNodeBridge(
        yield* spawnBridge(BRIDGE_TEST_PROFILE),
      );
      const client = createLocalNodeClient(bridge.transport);
      const statuses = yield* Effect.forEach(
        Array.from({ length: 8 }, (_, index) => index),
        (index) =>
          call((signal) =>
            client.status({
              messageId: `bridge_many_${String(index)}`,
              signal,
            }),
          ),
        { concurrency: "unbounded" },
      );
      expect(new Set(statuses.map((status) => status.pid)).size).toBe(1);
    }),
  );

  live(
    "reports a malformed envelope as invalid_request without reaching the Node",
    () =>
      Effect.gen(function* () {
        const bridge = yield* openNodeBridge(
          yield* spawnBridge(BRIDGE_TEST_PROFILE),
        );
        const error = yield* call(() =>
          bridge.transport.request({
            kind: "request",
            messageId: "bridge_bad_1",
            payload: { method: "node.erase" },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
        ).pipe(Effect.flip);
        expect(error).toBeInstanceOf(MaiaClientError);
        expect(error).toMatchObject({ code: "invalid_request" });
      }),
  );

  live("drains and exits 0 when its input ends", () =>
    Effect.gen(function* () {
      const handle = yield* spawnBridge(BRIDGE_TEST_PROFILE);
      yield* Stream.empty.pipe(Stream.run(handle.stdin));
      const [output, code] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText, Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect(Number(code)).toBe(0);
      expect(JSON.parse(output.trim())).toMatchObject({ type: "ready" });
    }),
  );

  live(
    "closes with a protocol error on an oversized frame, logging to stderr alone",
    () =>
      Effect.gen(function* () {
        const handle = yield* spawnBridge(BRIDGE_TEST_PROFILE);
        // The bridge exits once the frame passes its limit, so the rest of the
        // frame can meet a closed pipe.
        yield* Stream.make(new Uint8Array(1_200_000).fill(120)).pipe(
          Stream.run(handle.stdin),
          Effect.catchIf(isClosedPipe, () => Effect.void),
        );
        const [output, diagnostics, code] = yield* Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText, Stream.mkString),
            handle.stderr.pipe(Stream.decodeText, Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        expect(Number(code)).toBe(BRIDGE_EXIT_PROTOCOL);
        const frames = output
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line): unknown => JSON.parse(line));
        expect(frames).toEqual([expect.objectContaining({ type: "ready" })]);
        expect(diagnostics).toContain("maia.node.bridge.protocol_violation");
      }),
  );

  live("tells the caller when no Node answers for the profile", () =>
    Effect.gen(function* () {
      const handle = yield* spawnBridge("absent-profile");
      const error = yield* openNodeBridge(handle).pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "node_unavailable" });
      expect(Number(yield* handle.exitCode)).toBe(BRIDGE_EXIT_UNAVAILABLE);
    }),
  );
});
