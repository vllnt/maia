import { randomBytes } from "node:crypto";
import process from "node:process";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { createLocalNodeClient } from "@maiaos/sdk";
import { Clock, Console, Effect, Layer } from "effect";

import { openNodeBridge } from "../dist/remote/bridge/index.js";
import {
  RemoteCommand,
  sshRemoteCommand,
} from "../dist/remote/command/index.js";
import { renderBridgeScript } from "../dist/remote/host/index.js";

/**
 * Measures request latency over the SSH stdio bridge, one request at a time:
 * `node.status` as the read and a granted port lease (released after each
 * sample) as the mutation.
 *
 * Usage: node services/node/scripts/remote-bridge-latency.mjs <ssh-host> <launcher> [samples]
 */

const [host, launcher, samplesText = "50"] = process.argv.slice(2);
const samples = Number(samplesText);
/** Fresh command IDs per run, so no sample replays an earlier receipt. */
const runId = randomBytes(6).toString("hex");
if (host === undefined || launcher === undefined || !(samples >= 5)) {
  throw new Error(
    "Usage: remote-bridge-latency.mjs <ssh-host> <launcher> [samples>=5]",
  );
}

/** @param {ReadonlyArray<number>} values @param {number} quantile */
const percentile = (values, quantile) => {
  const sorted = values.toSorted((left, right) => left - right);
  return (
    sorted[
      Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)
    ] ?? Number.NaN
  );
};

/** @param {string} label @param {ReadonlyArray<number>} values */
const summary = (label, values) =>
  `${label}: n=${String(values.length)} p50=${percentile(values, 0.5).toFixed(1)} ms p95=${percentile(values, 0.95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms`;

/** @template TValue @param {() => Promise<TValue>} call */
const timed = (call) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeNanos;
    const value = yield* Effect.promise(call);
    const finished = yield* Clock.currentTimeNanos;
    return /** @type {const} */ ([value, Number(finished - started) / 1e6]);
  });

/** @param {import("@maiaos/sdk").LocalNodeClient} client @param {number} index */
const mutationSample = (client, index) =>
  Effect.gen(function* () {
    const [acquired, milliseconds] = yield* timed(() =>
      client.acquirePortLease(
        {
          commandId: `bridge_latency_acquire_${runId}_${String(index)}`,
          purpose: "bridge-latency",
        },
        { messageId: `bridge_latency_acquire_${runId}_${String(index)}` },
      ),
    );
    yield* Effect.promise(() =>
      client.releasePortLease(
        {
          commandId: `bridge_latency_release_${runId}_${String(index)}`,
          leaseId: acquired.lease.leaseId,
        },
        { messageId: `bridge_latency_release_${runId}_${String(index)}` },
      ),
    );
    return milliseconds;
  });

const program = Effect.scoped(
  Effect.gen(function* () {
    const command = yield* RemoteCommand;
    const [bridge, openMilliseconds] = yield* Effect.gen(function* () {
      const started = yield* Clock.currentTimeNanos;
      const handle = yield* command.spawn(renderBridgeScript(launcher));
      const opened = yield* openNodeBridge(handle);
      const finished = yield* Clock.currentTimeNanos;
      return /** @type {const} */ ([opened, Number(finished - started) / 1e6]);
    });
    const client = createLocalNodeClient(bridge.transport);
    const indexes = Array.from({ length: samples }, (_, index) => index);
    yield* Effect.forEach(indexes.slice(0, 5), (index) =>
      timed(() =>
        client.status({ messageId: `bridge_latency_warm_${String(index)}` }),
      ),
    );
    const reads = yield* Effect.forEach(indexes, (index) =>
      timed(() =>
        client.status({ messageId: `bridge_latency_read_${String(index)}` }),
      ).pipe(Effect.map(([, milliseconds]) => milliseconds)),
    );
    const mutations = yield* Effect.forEach(indexes, (index) =>
      mutationSample(client, index),
    );
    yield* Console.log(
      `bridge open (ssh connect + discovery + hello): ${openMilliseconds.toFixed(1)} ms`,
    );
    yield* Console.log(summary("read node.status", reads));
    yield* Console.log(summary("mutation port.lease.acquire", mutations));
  }),
);

const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

await Effect.runPromise(
  program.pipe(
    Effect.provide(sshRemoteCommand(host)),
    Effect.provide(platform),
  ),
);
