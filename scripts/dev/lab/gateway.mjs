import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { setTimeout } from "node:timers";

/**
 * The offline gateway of `pnpm dev:lab scenario stress`: a loopback HTTP server
 * that answers the Responses API stream the Node's Codex reads, with no model
 * behind it. A prompt that carries `maia-stress-fail=<mode>` meets that failure
 * on every request, so a Codex retry meets it again and the load plan, not
 * chance, decides which turns fail (D-133). The soak's prompts carry
 * `maia-soak-delay=<ms>`, which holds the reply that long, so a turn stays
 * running while the soak queues, steers or interrupts it.
 */

/** @type {ReadonlyArray<"http5xx" | "malformed" | "timeout">} */
export const failureModes = ["http5xx", "malformed", "timeout"];

/** The tokens every reply reports. */
export const replyUsage = { inputTokens: 12, outputTokens: 8 };

const marker = /maia-stress-fail=(http5xx|malformed|timeout)/u;
const delayMarker = /maia-soak-delay=(\d{1,6})/gu;
const latencyMilliseconds = 50;
const maximumDelayMilliseconds = 60_000;
const pieces = [
  "Stress reply: ",
  "the offline gateway ",
  "answered this turn.",
];

/** The failure a request body asks for. @param {string} body */
export const requestedFailure = (body) => marker.exec(body)?.[1];

/** The hold the latest delay marker of a request body asks for, at most a minute. A Codex request repeats the earlier turns of its Session, so the last marker is this turn's. @param {string} body */
export const requestedDelay = (body) =>
  Math.min(
    maximumDelayMilliseconds,
    Number([...body.matchAll(delayMarker)].at(-1)?.[1] ?? 0),
  );

/** One server-sent event. @param {string} type @param {string} fields The JSON fields after the type. */
const frame = (type, fields) =>
  `event: ${type}\ndata: {"type":"${type}",${fields}}\n\n`;

/** @param {string} content */
const message = (content) =>
  `"item":{"content":${content},"id":"msg_stress","role":"assistant","type":"message"}`;

/** The stream of one reply: created, the text in deltas, the finished message, then completed with its token usage. */
export const replyFrames = [
  frame("response.created", '"response":{"id":"resp_stress"}'),
  frame("response.output_item.added", message("[]")),
  ...pieces.map((delta) =>
    frame(
      "response.output_text.delta",
      `"content_index":0,"delta":${JSON.stringify(delta)},"item_id":"msg_stress","output_index":0`,
    ),
  ),
  frame(
    "response.output_item.done",
    message(
      `[{"text":${JSON.stringify(pieces.join(""))},"type":"output_text"}]`,
    ),
  ),
  frame(
    "response.completed",
    `"response":{"id":"resp_stress","usage":{"input_tokens":${String(replyUsage.inputTokens)},"output_tokens":${String(replyUsage.outputTokens)},"total_tokens":${String(replyUsage.inputTokens + replyUsage.outputTokens)}}}`,
  ),
];

/**
 * Answers one request: a stream after the latency, or the injected failure.
 * `timeout` sends the first frame and holds the stream until the gateway stops.
 * @param {import("node:http").ServerResponse} response @param {string | undefined} failure @param {number} delay
 */
const respond = (response, failure, delay) => {
  if (failure === "http5xx") {
    response.writeHead(500, { ["content-type"]: "application/json" });
    response.end('{"error":"injected failure"}');
    return;
  }
  response.writeHead(200, { ["content-type"]: "text/event-stream" });
  if (failure === "malformed") {
    response.end("event: response.created\ndata: {not json\n\n");
    return;
  }
  const [created = "", ...rest] = replyFrames;
  response.write(created);
  if (failure === "timeout") return;
  setTimeout(() => {
    if (!response.destroyed) response.end(rest.join(""));
  }, latencyMilliseconds + delay).unref();
};

/** @param {import("node:http").Server} server @param {number} port @returns {Promise<number>} */
const listen = (server, port) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("The stress gateway has no TCP address."));
        return;
      }
      resolve(address.port);
    });
  });

/** Counts and answers each request. A request that breaks off adds to `aborted` and loses its response. @param {Record<string, number>} counts @returns {import("node:http").RequestListener} */
const handler = (counts) => (request, response) => {
  text(request)
    .then((body) => {
      counts.requests = (counts.requests ?? 0) + 1;
      if (request.method !== "POST" || request.url !== "/v1/responses") {
        response.writeHead(404).end();
        return;
      }
      const failure = requestedFailure(body);
      counts[failure ?? "ok"] = (counts[failure ?? "ok"] ?? 0) + 1;
      respond(response, failure, requestedDelay(body));
    })
    .catch(() => {
      counts.aborted = (counts.aborted ?? 0) + 1;
      response.destroy();
    });
};

/**
 * Starts the gateway on loopback. `stop` ends held streams, closes the port
 * and returns the requests it served, by kind.
 * @param {Readonly<{ port?: number }>} [options]
 */
export const startGateway = async ({ port = 0 } = {}) => {
  const counts = {
    aborted: 0,
    http5xx: 0,
    malformed: 0,
    ok: 0,
    requests: 0,
    timeout: 0,
  };
  const server = createServer(handler(counts));
  const actual = await listen(server, port);
  return {
    port: actual,
    stop: () =>
      /** @type {Promise<Record<string, number>>} */ (
        new Promise((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve({ ...counts });
          });
        })
      ),
    url: `http://127.0.0.1:${String(actual)}`,
  };
};
