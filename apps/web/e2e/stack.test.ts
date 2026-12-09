import { request } from "node:https";
import { connect, createServer } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Front } from "../scripts/front.ts";
import { listen, type Upstream } from "../scripts/testing/upstream.ts";

import { openSeededStack, type StackNode, stopStack } from "./stack.ts";

/** The status and body of a GET over verified TLS through the front. */
const httpsGet = (front: Pick<Front, "certificate" | "origin">, path: string) =>
  new Promise<{ readonly body: string; readonly status: number }>(
    (resolve, reject) => {
      request(
        `${front.origin}${path}`,
        { ca: front.certificate },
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
      )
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

/** Whether connecting to `origin` fails because the listener closed. */
const isRefused = (origin: string): Promise<boolean> =>
  new Promise((resolve) => {
    const { hostname, port } = new URL(origin);
    const socket = connect({ host: hostname, port: Number(port) }, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => {
      resolve(true);
    });
  });

/** A barrier that releases all `count` callers once the last one arrives. */
const barrierOf = (count: number) => {
  const state = { arrived: 0 };
  const gate = Promise.withResolvers<boolean>();
  return async () => {
    state.arrived += 1;
    if (state.arrived >= count) gate.resolve(true);
    await gate.promise;
  };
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
    const waitAll = barrierOf(concurrency);
    const upstreams = await Promise.all(
      Array.from({ length: concurrency }, (_, index) =>
        listen(`node-${String(index)}`),
      ),
    );
    const observedDuringSetup: {
      readonly bound: boolean;
      readonly origin: string;
    }[] = [];
    const stacks = await Promise.all(
      upstreams.map((upstream, index) =>
        openSeededStack({
          nextPort: next.port,
          seed: async (node) => {
            await waitAll();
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
        }),
      ),
    );
    try {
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
      await Promise.all(stacks.map((stack) => stopStack(stack)));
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
  });
});
