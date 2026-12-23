/**
 * TEST INFRASTRUCTURE. The SDK's memory run: against a fresh test Node, it
 * connects and reads 1,000 times, then subscribes to the Node's observation
 * stream and leaves it 1,000 times, and samples the heap after a full GC,
 * the open handles and the timers every 100 cycles. A leak is a heap or a
 * handle count that keeps rising across the identical cycles.
 *
 *   node apps/web/e2e/memory/sdk.ts [--cycles 1000] [--out file.json]
 *
 * Build the Node, the CLI and the SDK first.
 */
import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
} from "@maiaos/protocol";
import { connectNodeApi, subscribeNodeApiObservations } from "@maiaos/sdk/node";

import { startNode } from "../stack/node.ts";

import { loadNow } from "./proc.ts";

const PROFILE = "web-e2e";

const argument = (name: string, fallback: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
};

const CYCLES = Number(argument("--cycles", "1000"));
const EVERY = Math.max(1, Math.floor(CYCLES / 10));
const OUT = argument("--out", "");

type Sample = {
  readonly arrayBuffersMiB: number;
  readonly cycle: number;
  readonly externalMiB: number;
  readonly handles: number;
  readonly heapMiB: number;
  readonly load: number;
  readonly rssMiB: number;
  readonly timers: number;
};

const isCollector = (value: unknown): value is () => void =>
  typeof value === "function";

setFlagsFromString("--expose-gc");
const gc: unknown = runInNewContext("gc");

/** Collects garbage twice, so the heap holds what is still reachable and nothing else. */
const collect = (): void => {
  if (!isCollector(gc)) throw new Error("This Node cannot expose its GC.");
  gc();
  gc();
};

const settle = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

const mib = (bytes: number, places = 2) =>
  Math.round((bytes / 2 ** 20) * 10 ** places) / 10 ** places;

const sample = async (cycle: number): Promise<Sample> => {
  await settle();
  collect();
  const resources = process.getActiveResourcesInfo();
  const memory = process.memoryUsage();
  return {
    arrayBuffersMiB: mib(memory.arrayBuffers),
    cycle,
    externalMiB: mib(memory.external),
    handles: resources.filter((kind) => kind !== "Timeout").length,
    heapMiB: mib(memory.heapUsed),
    load: loadNow(),
    rssMiB: mib(memory.rss, 1),
    timers: resources.filter((kind) => kind === "Timeout").length,
  };
};

type Cycle = (index: number) => Promise<void>;

/** Runs `cycle` from `index` through `CYCLES` and samples every `EVERY` cycles. */
const repeat = async (
  cycle: Cycle,
  index: number,
  samples: Sample[],
): Promise<readonly Sample[]> => {
  if (index > CYCLES) return samples;
  await cycle(index);
  if (index % EVERY === 0) samples.push(await sample(index));
  return repeat(cycle, index + 1, samples);
};

const loop = async (name: string, cycle: Cycle) => {
  const samples = await repeat(cycle, 1, [await sample(0)]);
  console.info(name);
  samples.forEach((row) => {
    console.info(JSON.stringify(row));
  });
  return samples;
};

/** Reads until the first snapshot frame, then leaves the stream. */
const untilSnapshot = async (
  frames: AsyncIterable<{ readonly kind: string }>,
) => {
  const iterator = frames[Symbol.asyncIterator]();
  const next = async (): Promise<void> => {
    const { done, value } = await iterator.next();
    if (done === true || value.kind === "snapshot") return;
    return next();
  };
  await next();
  await iterator.return?.();
};

const node = await startNode("https://127.0.0.1:9");
try {
  const { descriptor } = await connectNodeApi({
    profile: PROFILE,
    runtimeRootOverride: node.root,
  });
  const { credentialPath, endpoint, instanceId } = descriptor;
  const credential = await readFile(credentialPath, "utf8").then((text) =>
    text.trim(),
  );

  const connect = await loop("connect, read, drop", async (index) => {
    const { client } = await connectNodeApi({
      profile: PROFILE,
      runtimeRootOverride: node.root,
    });
    await client.status({ messageId: `memory_connect_${String(index)}` });
  });

  const subscribe = await loop("subscribe, first frame, leave", (index) =>
    untilSnapshot(
      subscribeNodeApiObservations({
        credential,
        endpoint,
        subscribe: {
          kind: "subscribe",
          messageId: `memory_observe_${String(index)}`,
          operationId: "observe.events",
          parameters: {
            maxBatchRecords: 1,
            scopes: [{ instanceId, kind: "node" }],
          },
          protocolVersion: MAIA_PROTOCOL_VERSION,
          schemaVersion: NODE_API_SCHEMA_VERSION,
        },
      }),
    ),
  );

  const report = { connect, cycles: CYCLES, subscribe };
  if (OUT !== "")
    await writeFile(OUT, `${JSON.stringify(report, undefined, 2)}\n`);
} finally {
  await node.stop();
}
