import assert from "node:assert/strict";
import { connect } from "node:net";
import process from "node:process";
import test, { after } from "node:test";
import { setTimeout } from "node:timers";
import { TextDecoder } from "node:util";

import { pick } from "../nodes/json.mjs";

import {
  failureModes,
  replyFrames,
  requestedDelay,
  requestedFailure,
  startGateway,
} from "./gateway.mjs";

const hangGuardMilliseconds = 20_000;

void test("holds a reply for the last delay marker, at most a minute", () => {
  assert.equal(requestedDelay("no marker"), 0);
  assert.equal(requestedDelay("maia-soak-delay=1500"), 1500);
  assert.equal(
    requestedDelay("earlier maia-soak-delay=9000 later maia-soak-delay=20"),
    20,
  );
  assert.equal(requestedDelay("maia-soak-delay=999999"), 60_000);
});

const hangGuard = () => globalThis.AbortSignal.timeout(hangGuardMilliseconds);

/** @type {Array<{ stop: () => Promise<unknown> }>} */
const opened = [];

after(async () => {
  await Promise.all(opened.map((gateway) => gateway.stop()));
});

/** Starts a gateway and registers its cleanup at once, so a failed assertion cannot leave it listening. */
const open = async () => {
  const gateway = await startGateway();
  opened.push(gateway);
  return gateway;
};

/** @param {string} stream @returns {ReadonlyArray<{ data: string; event: string }>} */
const parseFrames = (stream) =>
  stream
    .split("\n\n")
    .filter((block) => block !== "")
    .map((block) => {
      const [event = "", data = ""] = block.split("\n");
      return {
        data: data.replace("data: ", ""),
        event: event.replace("event: ", ""),
      };
    });

/** @param {string} url @param {string} prompt */
const post = (url, prompt) =>
  globalThis.fetch(`${url}/v1/responses`, {
    body: JSON.stringify({ input: prompt }),
    method: "POST",
    signal: hangGuard(),
  });

/** Whether connecting to the port fails. @param {number} port */
const refusesConnections = (port) =>
  new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => {
      resolve(true);
    });
  });

void test("frames a Responses stream: created, deltas, the finished message, completed with usage", () => {
  const frames = parseFrames(replyFrames.join(""));
  const payloads = frames.map(
    ({ data }) => /** @type {unknown} */ (JSON.parse(data)),
  );
  const events = frames.map(({ event }) => event);
  assert.deepEqual(events, [
    "response.created",
    "response.output_item.added",
    ...Array.from({ length: 3 }, () => "response.output_text.delta"),
    "response.output_item.done",
    "response.completed",
  ]);
  assert.deepEqual(
    payloads.map((payload) => pick(payload, "type")),
    events,
  );
  const text = payloads.map((payload) => pick(payload, "delta") ?? "").join("");
  assert.equal(pick(payloads.at(-2), "item", "content", "0", "text"), text);
  assert.deepEqual(
    pick(payloads.at(-1), "response", "usage"),
    Object.fromEntries([
      ["input_tokens", 12],
      ["output_tokens", 8],
      ["total_tokens", 20],
    ]),
  );
});

void test("reads the failure a prompt asks for from a request body", () => {
  assert.deepEqual(failureModes, ["http5xx", "malformed", "timeout"]);
  assert.equal(requestedFailure('{"input":"hello"}'), undefined);
  failureModes.forEach((mode) => {
    assert.equal(
      requestedFailure(`{"input":"n=3 maia-stress-fail=${mode}"}`),
      mode,
    );
  });
  assert.equal(requestedFailure("maia-stress-fail=other"), undefined);
});

void test("serves a stream, a 5xx, a malformed stream and a 404, and counts them", async () => {
  const gateway = await open();
  assert.match(gateway.url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const healthy = await post(gateway.url, "hello");
  assert.equal(healthy.status, 200);
  assert.match(healthy.headers.get("content-type") ?? "", /event-stream/u);
  const events = parseFrames(await healthy.text()).map(({ event }) => event);
  assert.equal(events.at(-1), "response.completed");
  const unavailable = await post(gateway.url, "maia-stress-fail=http5xx");
  assert.equal(unavailable.status, 500);
  const malformed = await post(gateway.url, "maia-stress-fail=malformed");
  const [garbled] = parseFrames(await malformed.text());
  assert.throws(() => JSON.parse(garbled?.data ?? ""), SyntaxError);
  const missing = await globalThis.fetch(`${gateway.url}/v1/other`, {
    signal: hangGuard(),
  });
  assert.equal(missing.status, 404);
  const counts = await gateway.stop();
  assert.deepEqual(counts, {
    aborted: 0,
    http5xx: 1,
    malformed: 1,
    ok: 1,
    requests: 4,
    timeout: 0,
  });
});

void test("survives a request whose body is cut off, and keeps serving", async () => {
  const gateway = await open();
  const socket = connect(gateway.port, "127.0.0.1");
  await new Promise((resolve) => {
    socket.once("connect", resolve);
  });
  socket.write(
    "POST /v1/responses HTTP/1.1\r\nHost: x\r\nContent-Length: 500\r\n\r\n{",
  );
  socket.destroy();
  const unhandled = await new Promise((resolve) => {
    const seen = () => {
      resolve(true);
    };
    process.once("unhandledRejection", seen);
    setTimeout(() => {
      process.off("unhandledRejection", seen);
      resolve(false);
    }, 300);
  });
  assert.equal(unhandled, false);
  const healthy = await post(gateway.url, "hello");
  assert.equal(healthy.status, 200);
  await healthy.text();
  const counts = await gateway.stop();
  assert.equal(counts.aborted, 1);
  assert.equal(counts.ok, 1);
});

void test("holds a timeout stream open until the gateway stops, then frees its port", async () => {
  const gateway = await open();
  const held = await post(gateway.url, "maia-stress-fail=timeout");
  assert.equal(held.status, 200);
  const reader = held.body?.getReader();
  const first = await reader?.read();
  const chunk = first?.value;
  assert.ok(chunk instanceof Uint8Array);
  assert.match(new TextDecoder().decode(chunk), /response\.created/u);
  const ended = reader?.read().then(
    ({ done }) => done,
    () => true,
  );
  const counts = await gateway.stop();
  assert.equal(await ended, true);
  assert.equal(counts.timeout, 1);
  assert.equal(await refusesConnections(gateway.port), true);
});
