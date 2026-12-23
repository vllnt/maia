import { request } from "node:https";
import { connect, createServer } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Front } from "../../scripts/front/front.ts";
import { listen, type Upstream } from "../../scripts/testing/upstream.ts";

import { openSeededStack, type StackNode, stopStack } from "./stack.ts";

const PROBE_TIMEOUT_MS = 5000;

/** The status and body of a GET over verified TLS through the front. */
const httpsGet = (front: Pick<Front, "certificate" | "origin">, path: string) =>
  new Promise<{ readonly body: string; readonly status: number }>(
    (resolve, reject) => {
      const outgoing = request(
        `${front.origin}${path}`,
        { ca: front.certificate, timeout: PROBE_TIMEOUT_MS },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            resolve({
              body: Buffer.concat(chunks).toString("utf8"),
              status: response.statusCode ?? 0,
            });
          });
        },
      );
      outgoing
        .on("timeout", () => {
          outgoing.destroy(new Error(`Timed out requesting ${path}`));
        })
        .on("error", reject)
        .end();
    },
  );

/** Whether a listening socket holds `port` on 127.0.0.1. */
const isPortBound = (port: number): Promise<boolean> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(true);
      else reject(error);
    });
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => {
        resolve(false);
      });
    });
  });

/** Whether connecting to `origin` fails with ECONNREFUSED because the listener closed. */
const isRefused = (origin: string): Promise<boolean> =>
  new Promise((resolve, reject) => {
    const { hostname, port } = new URL(origin);
    const socket = connect({ host: hostname, port: Number(port) }, () => {
      socket.destroy();
      resolve(false);
    });
    socket.setTimeout(PROBE_TIMEOUT_MS, () => {
      socket.destroy(new Error(`Timed out connecting to ${origin}`));
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") resolve(true);
      else reject(error);
    });
  });

type BarrierWaiter = {
  readonly reject: (reason: Error) => void;
  readonly resolve: () => void;
};

const asError = (reason: unknown): Error =>
  reason instanceof Error ? reason : new Error(String(reason));

/** A barrier that releases all `count` callers once the last arrives, or fails on `abort` or deadline. */
const barrierOf = (count: number, timeoutMs = PROBE_TIMEOUT_MS) => {
  const state: { arrived: number; error?: Error; settled: boolean } = {
    arrived: 0,
    settled: false,
  };
  const waiters: BarrierWaiter[] = [];
  const settle = (error?: Error) => {
    if (state.settled) return;
    state.settled = true;
    if (error !== undefined) state.error = error;
    clearTimeout(timer);
    waiters.splice(0).forEach((waiter) => {
      if (error === undefined) waiter.resolve();
      else waiter.reject(error);
    });
  };
  const timer = setTimeout(() => {
    settle(
      new Error(
        `Barrier timed out with ${String(state.arrived)}/${String(count)} arrived`,
      ),
    );
  }, timeoutMs);
  return {
    abort: (reason: unknown) => {
      settle(asError(reason));
    },
    wait: () => {
      if (state.settled)
        return state.error === undefined
          ? Promise.resolve()
          : Promise.reject(state.error);
      state.arrived += 1;
      if (state.arrived >= count) {
        settle();
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        waiters.push({ reject, resolve });
      });
    },
  };
};

/** Collects every fulfilled value into `target` and throws the first rejection, if any. */
const collectSettled = <TValue>(
  results: readonly PromiseSettledResult<TValue>[],
  target: TValue[],
): void => {
  results.forEach((entry) => {
    if (entry.status === "fulfilled") target.push(entry.value);
  });
  const failed = results.find(
    (entry): entry is PromiseRejectedResult => entry.status === "rejected",
  );
  if (failed !== undefined) throw failed.reason;
};

describe("e2e stack lifecycle", () => {
  let next: Upstream;

  beforeAll(async () => {
    next = await listen("next");
  });

  afterAll(async () => {
    await next.close();
  });

  it("binds distinct origins concurrently without releasing ports during setup", async () => {
    const concurrency = 6;
    const barrier = barrierOf(concurrency);
    const upstreams: Upstream[] = [];
    const stacks: { readonly front: Front; readonly node: StackNode }[] = [];
    try {
      const openedUpstreams = await Promise.allSettled(
        Array.from({ length: concurrency }, (_, index) =>
          listen(`node-${String(index)}`),
        ),
      );
      collectSettled(openedUpstreams, upstreams);
      const observedDuringSetup: {
        readonly bound: boolean;
        readonly origin: string;
      }[] = [];
      const started = await Promise.allSettled(
        upstreams.map((upstream, index) =>
          openSeededStack({
            nextPort: next.port,
            seed: async (node) => {
              await barrier.wait();
              return { index, origin: node.origin };
            },
            startNode: async (panelOrigin) => {
              const port = Number(new URL(panelOrigin).port);
              observedDuringSetup.push({
                bound: await isPortBound(port),
                origin: panelOrigin,
              });
              return {
                origin: `http://127.0.0.1:${String(upstream.port)}`,
                stop: () => upstream.close(),
              };
            },
          }).catch((error: unknown) => {
            barrier.abort(error);
            throw error;
          }),
        ),
      );
      collectSettled(started, stacks);
      const origins = stacks.map(({ front }) => front.origin);
      expect(new Set(origins).size).toBe(concurrency);
      expect(observedDuringSetup.every(({ bound }) => bound)).toBe(true);
      const answers = await Promise.all(
        stacks.map(async ({ front }) => ({
          next: await httpsGet(front, "/preview"),
          panel: await httpsGet(front, "/panel/api/operations"),
        })),
      );
      answers.forEach((answer, index) => {
        expect(answer.panel).toStrictEqual({
          body: `node-${String(index)} /panel/api/operations`,
          status: 200,
        });
        expect(answer.next).toStrictEqual({
          body: "next /preview",
          status: 200,
        });
        expect(upstreams[index]?.hosts).toStrictEqual([
          new URL(stacks[index]?.front.origin ?? "").host,
        ]);
      });
    } finally {
      await Promise.allSettled([
        ...stacks.map((stack) => stopStack(stack)),
        ...upstreams.map((upstream) => upstream.close()),
      ]);
    }
    const closed = await Promise.all(
      stacks.map(({ front }) => isRefused(front.origin)),
    );
    expect(closed.every(Boolean)).toBe(true);
  });

  it("closes the bound front listener when startNode fails", async () => {
    const captured: { origin?: string } = {};
    const boom = new Error("node start failed");
    await expect(
      openSeededStack({
        nextPort: next.port,
        seed: () => Promise.resolve("unused"),
        startNode: async (panelOrigin): Promise<StackNode> => {
          captured.origin = panelOrigin;
          expect(await isPortBound(Number(new URL(panelOrigin).port))).toBe(
            true,
          );
          throw boom;
        },
      }),
    ).rejects.toBe(boom);
    expect(captured.origin).toBeDefined();
    expect(await isRefused(captured.origin ?? "")).toBe(true);
  });

  it("closes the bound front listener and stops the Node when seeding fails", async () => {
    const upstream = await listen("node-fail");
    const state = { origin: "", stopped: 0 };
    const boom = new Error("seed failed");
    try {
      await expect(
        openSeededStack({
          nextPort: next.port,
          seed: () => Promise.reject(boom),
          startNode: (panelOrigin) => {
            state.origin = panelOrigin;
            return Promise.resolve({
              origin: `http://127.0.0.1:${String(upstream.port)}`,
              stop: async () => {
                state.stopped += 1;
                await upstream.close();
                throw new Error("stop secondary failure");
              },
            });
          },
        }),
      ).rejects.toBe(boom);
      expect(state.stopped).toBe(1);
      expect(await isRefused(state.origin)).toBe(true);
    } finally {
      await upstream.close();
    }
  });

  it("rejects a colliding bind and closes all peer upstreams and bound fronts on partial failure", async () => {
    const occupier = await listen("occupier");
    const peerUpstreams: Upstream[] = [];
    const peerOrigins: string[] = [];
    const barrier = barrierOf(3);
    const boom = new Error("early peer start failure");
    try {
      const bindResults = await Promise.allSettled([
        listen("peer-0"),
        listen("peer-1"),
        listen("colliding", { port: occupier.port }),
      ]);
      expect(() => {
        collectSettled(bindResults, peerUpstreams);
      }).toThrow(/EADDRINUSE/u);
      expect(peerUpstreams).toHaveLength(2);

      const started = await Promise.allSettled([
        openSeededStack({
          nextPort: next.port,
          seed: () => Promise.resolve("unused"),
          startNode: (panelOrigin) => {
            peerOrigins.push(panelOrigin);
            return Promise.reject(boom);
          },
        }).catch((error: unknown) => {
          barrier.abort(error);
          throw error;
        }),
        ...peerUpstreams.map((upstream) =>
          openSeededStack({
            nextPort: next.port,
            seed: async () => {
              await barrier.wait();
              return "seeded";
            },
            startNode: (panelOrigin) => {
              peerOrigins.push(panelOrigin);
              return Promise.resolve({
                origin: `http://127.0.0.1:${String(upstream.port)}`,
                stop: () => upstream.close(),
              });
            },
          }),
        ),
      ]);
      expect(
        started.map(
          (entry) => entry.status === "rejected" && entry.reason === boom,
        ),
      ).toStrictEqual([true, true, true]);
      const closedFronts = await Promise.all(
        peerOrigins.map((origin) => isRefused(origin)),
      );
      const closedUpstreams = await Promise.all(
        peerUpstreams.map(({ port }) =>
          isRefused(`http://127.0.0.1:${String(port)}`),
        ),
      );
      expect(closedFronts).toStrictEqual([true, true, true]);
      expect(closedUpstreams).toStrictEqual([true, true]);
    } finally {
      await Promise.allSettled([
        occupier.close(),
        ...peerUpstreams.map((upstream) => upstream.close()),
      ]);
    }
  });
});
