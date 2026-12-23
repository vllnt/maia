import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sleep, times, whilst } from "../../testing/timing.ts";
import {
  freePort,
  get,
  listen,
  upgrade,
  type Upstream,
} from "../../testing/upstream.ts";

import { type Proxy, startProxy } from "./proxy.ts";
import { type ServingState, statePath, writeState } from "./state.ts";

const HOST = { host: "maia.example" };

/** The body of a GET through a proxy, with the browser's Host. */
const bodyOf = async (port: number, path: string): Promise<string> => {
  const answer = await get(port, path, HOST);
  return answer.body;
};

const serving = (color: "blue" | "green"): ServingState => ({
  color,
  previous: "",
  release: `/releases/${color}`,
  version: "1.0.0",
});

describe("the front proxy", () => {
  let root = "";
  let blue: Upstream;
  let green: Upstream;
  let node: Upstream;
  let proxy: Proxy;

  const start = (nodePort: number, holdMs = 30_000, maxHeld = 256) =>
    Effect.runPromise(
      startProxy({
        colorPorts: { blue: blue.port, green: green.port },
        holdMs,
        maxHeld,
        nodePort,
        port: 0,
        statePath: statePath(root),
      }),
    );

  const use = (color: "blue" | "green") =>
    Effect.runPromise(writeState(statePath(root), serving(color)));

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "maia-web-proxy-"));
    blue = await listen("blue");
    green = await listen("green");
    node = await listen("node");
    proxy = await start(node.port);
    await use("blue");
  });

  afterAll(async () => {
    await Effect.runPromise(proxy.close);
    await Promise.all([blue.close(), green.close(), node.close()]);
    await rm(root, { force: true, recursive: true });
  });

  it("sends /panel/ to the Node and every other path to the live colour", async () => {
    await use("blue");
    const paths = [
      "/panel/api/operations",
      "/panel",
      "/sessions?x=1",
      "/panelist",
    ];
    const answers = await Promise.all(
      paths.map((path) => bodyOf(proxy.port, path)),
    );
    expect(answers).toStrictEqual([
      "node /panel/api/operations",
      "node /panel",
      "blue /sessions?x=1",
      "blue /panelist",
    ]);
  });

  it("leaves the Host as the browser sent it", async () => {
    node.hosts.length = 0;
    blue.hosts.length = 0;
    await get(proxy.port, "/panel/", HOST);
    await get(proxy.port, "/", HOST);
    expect(node.hosts).toStrictEqual(["maia.example"]);
    expect(blue.hosts).toStrictEqual(["maia.example"]);
  });

  it("tunnels an upgrade to the upstream that owns the path, with the Host unchanged", async () => {
    node.hosts.length = 0;
    expect(await upgrade(proxy.port, "/panel/observe", "ping")).toBe(
      "node:ping",
    );
    expect(await upgrade(proxy.port, "/_next/hmr", "ping")).toBe("blue:ping");
    expect(node.hosts).toStrictEqual(["maia.example"]);
  });

  it("sends the next request to the other colour once the state names it", async () => {
    await use("green");
    expect(await bodyOf(proxy.port, "/")).toBe("green /");
    expect(await upgrade(proxy.port, "/_next/hmr", "ping")).toBe("green:ping");
    await use("blue");
    expect(await bodyOf(proxy.port, "/")).toBe("blue /");
  });

  it("fails no request while the live colour switches back and forth", async () => {
    let switching = true;
    const switcher = times(300, (round) =>
      use(round % 2 === 0 ? "green" : "blue"),
    ).then(() => {
      switching = false;
    });
    let served = 0;
    const failures: string[] = [];
    const worker = () =>
      whilst(
        () => switching,
        async () => {
          const answer = await get(proxy.port, "/sessions", HOST);
          served += 1;
          if (
            answer.status !== 200 ||
            !/^(blue|green) \/sessions$/u.test(answer.body)
          ) {
            failures.push(`${String(answer.status)} ${answer.body}`);
          }
        },
      );
    await Promise.all([switcher, worker(), worker(), worker(), worker()]);
    expect(served).toBeGreaterThan(50);
    expect(failures).toStrictEqual([]);
  });

  it("finishes a running request on the colour it started on", async () => {
    const slow = await listen("slow", { delayMs: 400 });
    const side = await Effect.runPromise(
      startProxy({
        colorPorts: { blue: slow.port, green: green.port },
        holdMs: 1000,
        maxHeld: 4,
        nodePort: node.port,
        port: 0,
        statePath: statePath(root),
      }),
    );
    await use("blue");
    const running = get(side.port, "/", HOST);
    await sleep(100);
    await use("green");
    const next = await get(side.port, "/", HOST);
    const finished = await running;
    expect(finished.body).toBe("slow /");
    expect(next.body).toBe("green /");
    await Effect.runPromise(side.close);
    await slow.close();
    await use("blue");
  });

  it("answers 503 for a colour path while no release is live", async () => {
    const empty = await mkdtemp(join(tmpdir(), "maia-web-proxy-empty-"));
    const lonely = await Effect.runPromise(
      startProxy({
        colorPorts: { blue: blue.port, green: green.port },
        holdMs: 100,
        maxHeld: 4,
        nodePort: node.port,
        port: 0,
        statePath: statePath(empty),
      }),
    );
    const answer = await get(lonely.port, "/", HOST);
    const panel = await get(lonely.port, "/panel/x", HOST);
    await Effect.runPromise(lonely.close);
    await rm(empty, { force: true, recursive: true });
    expect(answer.status).toBe(503);
    expect(panel.body).toBe("node /panel/x");
  });

  it("answers 502 when the live colour is down", async () => {
    const down = await freePort();
    const broken = await Effect.runPromise(
      startProxy({
        colorPorts: { blue: down, green: down },
        holdMs: 100,
        maxHeld: 4,
        nodePort: node.port,
        port: 0,
        statePath: statePath(root),
      }),
    );
    const answer = await get(broken.port, "/", HOST);
    await Effect.runPromise(broken.close);
    expect(answer.status).toBe(502);
  });
});

describe("the front proxy while the Node is down", () => {
  let root = "";
  let blue: Upstream;

  const start = (nodePort: number, holdMs: number, maxHeld = 256) =>
    Effect.runPromise(
      startProxy({
        colorPorts: { blue: blue.port, green: blue.port },
        holdMs,
        maxHeld,
        nodePort,
        port: 0,
        statePath: statePath(root),
      }),
    );

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "maia-web-hold-"));
    blue = await listen("blue");
    await Effect.runPromise(writeState(statePath(root), serving("blue")));
  });

  afterAll(async () => {
    await blue.close();
    await rm(root, { force: true, recursive: true });
  });

  it("holds a /panel/ request and answers it once the Node returns within the hold", async () => {
    const port = await freePort();
    const proxy = await start(port, 5000);
    const started = Date.now();
    const pending = get(proxy.port, "/panel/api", HOST);
    await sleep(600);
    const node = await listen("node", { port });
    const answer = await pending;
    const elapsed = Date.now() - started;
    await node.close();
    await Effect.runPromise(proxy.close);
    expect(answer.status).toBe(200);
    expect(answer.body).toBe("node /panel/api");
    expect(elapsed).toBeGreaterThanOrEqual(550);
  });

  it("answers 503 with a retry hint once the hold runs out", async () => {
    const proxy = await start(await freePort(), 500);
    const started = Date.now();
    const answer = await get(proxy.port, "/panel/api", HOST);
    const elapsed = Date.now() - started;
    await Effect.runPromise(proxy.close);
    expect(answer.status).toBe(503);
    expect(answer.headers["retry-after"]).toBe("5");
    expect(elapsed).toBeGreaterThanOrEqual(450);
    expect(elapsed).toBeLessThan(3000);
  });

  it("still answers the colour's paths at once", async () => {
    const proxy = await start(await freePort(), 5000);
    const started = Date.now();
    const answer = await get(proxy.port, "/sessions", HOST);
    const elapsed = Date.now() - started;
    await Effect.runPromise(proxy.close);
    expect(answer.body).toBe("blue /sessions");
    expect(elapsed).toBeLessThan(1000);
  });

  it("refuses at once a request beyond the hold limit", async () => {
    const proxy = await start(await freePort(), 3000, 1);
    const first = get(proxy.port, "/panel/a", HOST);
    await sleep(200);
    const started = Date.now();
    const second = await get(proxy.port, "/panel/b", HOST);
    const elapsed = Date.now() - started;
    expect(second.status).toBe(503);
    expect(elapsed).toBeLessThan(1000);
    await Effect.runPromise(proxy.close);
    await Promise.allSettled([first]);
  });

  it("holds an upgrade the same way, then refuses it", async () => {
    const proxy = await start(await freePort(), 400);
    const answer = await upgrade(proxy.port, "/panel/observe", "ping");
    await Effect.runPromise(proxy.close);
    expect(answer).toBe("HTTP/1.1 503 Service Unavailable");
  });

  it("frees the hold of a client that gives up", async () => {
    const port = await freePort();
    const proxy = await start(port, 5000, 1);
    const abandoned = new AbortController();
    const giveUp = fetch(`http://127.0.0.1:${String(proxy.port)}/panel/a`, {
      headers: HOST,
      signal: abandoned.signal,
    });
    await sleep(200);
    abandoned.abort();
    await Promise.allSettled([giveUp]);
    await sleep(300);
    const pending = get(proxy.port, "/panel/b", HOST);
    await sleep(200);
    const node = await listen("node", { port });
    const answer = await pending;
    await node.close();
    await Effect.runPromise(proxy.close);
    expect(answer.body).toBe("node /panel/b");
  });
});
