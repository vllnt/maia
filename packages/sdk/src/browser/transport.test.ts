import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
} from "@maiaos/protocol";

import { createLocalNodeClient } from "../client/index.js";
import { createNodeApiTransport } from "../node/index.js";
import { MaiaClientError } from "../request/index.js";
import { statusResponse } from "../testing/node-status.js";

import { createBrowserTransport } from "./index.js";

const ORIGIN = "http://127.0.0.1:41000";
const MESSAGE_ID = "request_drift";

type Captured = {
  readonly body: string;
  readonly headers: Headers;
  readonly init: RequestInit;
  readonly method: string;
  readonly url: URL;
};

/** A fetch that records the request and then fails it, so no network call happens. */
const recordingFetch = () => {
  const requests: Captured[] = [];
  const fetch: typeof globalThis.fetch = (input, init = {}) => {
    const { body, headers, method } = init;
    requests.push({
      body:
        body instanceof Uint8Array
          ? new TextDecoder().decode(body)
          : String(body),
      headers: new Headers(headers),
      init,
      method: String(method),
      url: new URL(String(input)),
    });
    return Promise.reject(new Error("recorded"));
  };
  return { fetch, requests };
};

const statusRequest = async (
  transport: Parameters<typeof createLocalNodeClient>[0],
) => {
  await createLocalNodeClient(transport)
    .status({ messageId: MESSAGE_ID })
    .catch(() => false);
};

/** A fetch that answers every request with this JSON body. */
const answer =
  (body: unknown): typeof globalThis.fetch =>
  () =>
    Promise.resolve(Response.json(body));

void test("the browser transport posts to the panel's operation path with the body and method of the Node API transport", async () => {
  const panel = recordingFetch();
  const node = recordingFetch();
  await statusRequest(
    createBrowserTransport({ fetch: panel.fetch, origin: ORIGIN }),
  );
  await statusRequest(
    createNodeApiTransport({
      credential: Buffer.alloc(32, 17).toString("base64url"),
      endpoint: {
        observationPath: "/api/v1/observations",
        operationPath: "/api/v1/operations",
        origin: ORIGIN,
        transport: "http-websocket",
      },
      fetch: node.fetch,
    }),
  );
  const [fromPanel] = panel.requests;
  const [fromNode] = node.requests;
  assert.equal(fromPanel?.url.pathname, NODE_API_PANEL_OPERATION_PATH);
  assert.equal(fromNode?.url.pathname, "/api/v1/operations");
  assert.equal(fromPanel?.url.origin, fromNode?.url.origin);
  assert.equal(fromPanel?.method, "POST");
  assert.equal(fromPanel?.method, fromNode?.method);
  assert.equal(fromPanel?.body, fromNode?.body);
  assert.equal(
    fromPanel?.headers.get("content-type"),
    fromNode?.headers.get("content-type"),
  );
});

void test("the browser transport sends the cookie of its own origin, the session value in the Node's header and no Authorization", async () => {
  const { fetch, requests } = recordingFetch();
  await statusRequest(
    createBrowserTransport({ fetch, origin: ORIGIN, session: () => "one" }),
  );
  const [request] = requests;
  assert.equal(request?.init.credentials, "same-origin");
  assert.equal(request?.headers.has("authorization"), false);
  assert.equal(request?.headers.get(NODE_API_PANEL_SESSION_HEADER), "one");
});

void test("the browser transport sends no session header before a sign-in", async () => {
  const { fetch, requests } = recordingFetch();
  await statusRequest(createBrowserTransport({ fetch, origin: ORIGIN }));
  assert.equal(requests[0]?.headers.has(NODE_API_PANEL_SESSION_HEADER), false);
});

void test("the browser transport tells the host a 401 ended the session and still hands back the Node's refusal", async () => {
  const refusal = {
    correlationId: MESSAGE_ID,
    kind: "response",
    messageId: "response_refused",
    payload: {
      error: {
        code: "authentication_failed",
        message: "Node API panel authentication failed.",
        retryable: false,
      },
      ok: false,
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  };
  const ended: string[] = [];
  const transport = createBrowserTransport({
    fetch: () => Promise.resolve(Response.json(refusal, { status: 401 })),
    onSignedOut: () => {
      ended.push("signed-out");
    },
    origin: ORIGIN,
  });
  assert.partialDeepStrictEqual(
    await transport.request({
      kind: "request",
      messageId: MESSAGE_ID,
      payload: { method: "node.status", parameters: {} },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }),
    { payload: { error: { code: "authentication_failed" } } },
  );
  assert.deepEqual(ended, ["signed-out"]);
});

const ENVELOPE = {
  kind: "request",
  messageId: MESSAGE_ID,
  payload: { method: "goal.show", parameters: { sessionId: "session_one" } },
  protocolVersion: MAIA_PROTOCOL_VERSION,
} as const;

const response = (payload: object) => ({
  correlationId: MESSAGE_ID,
  kind: "response",
  messageId: "response_drift",
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

void test("status detail preserves a Node warning and absolute readings", async () => {
  const base = statusResponse(MESSAGE_ID);
  const hostHealth = {
    cpuCores: 8,
    diskFreeGib: 4.6,
    diskPressure: "warn",
    observedAt: base.payload.result.startedAt,
    pressure: { level: "warn", resources: ["disk"] },
  };
  const client = createLocalNodeClient(
    createBrowserTransport({
      fetch: answer({
        ...base,
        payload: {
          ...base.payload,
          result: { ...base.payload.result, hostHealth },
        },
      }),
      origin: ORIGIN,
    }),
  );
  const status = await client.status({
    hostHealth: "pressure",
    messageId: MESSAGE_ID,
  });
  assert.deepEqual(status.hostHealth, hostHealth);
});

void test("status detail falls back on a legacy panel's uncorrelated frame refusal", async () => {
  const { correlationId: _, ...refusal } = response({
    error: {
      code: "frame_invalid",
      message: "The Node API request does not match the protocol schema.",
      retryable: false,
    },
    ok: false,
  });
  const raw = createBrowserTransport({
    fetch: () => Promise.resolve(Response.json(refusal, { status: 400 })),
    origin: ORIGIN,
  });
  assert.deepEqual(await raw.request(ENVELOPE), refusal);
  const requests: unknown[] = [];
  const legacy = statusResponse(MESSAGE_ID);
  const fetch: typeof globalThis.fetch = (_input, init) => {
    const { body } = init ?? {};
    const json =
      body instanceof Uint8Array
        ? new TextDecoder().decode(body)
        : String(body);
    requests.push(JSON.parse(json));
    return Promise.resolve(
      requests.length <= 2
        ? Response.json(refusal, { status: 400 })
        : Response.json(legacy),
    );
  };
  const client = createLocalNodeClient(
    createBrowserTransport({ fetch, origin: ORIGIN }),
  );
  assert.deepEqual(
    await client.status({ hostHealth: "pressure", messageId: MESSAGE_ID }),
    legacy.payload.result,
  );
  assert.partialDeepStrictEqual(requests, [
    {
      payload: {
        method: "node.status",
        parameters: { hostHealth: "pressure" },
      },
    },
    { payload: { method: "node.status", parameters: { hostHealth: true } } },
    { payload: { method: "node.status", parameters: {} } },
  ]);
});

void test("status detail refuses a frame error correlated to another panel request", async () => {
  let requests = 0;
  const client = createLocalNodeClient(
    createBrowserTransport({
      fetch: () => {
        requests += 1;
        return Promise.resolve(
          Response.json(
            {
              ...response({
                error: {
                  code: "frame_invalid",
                  message: "Frame refused.",
                  retryable: false,
                },
                ok: false,
              }),
              correlationId: "other_request",
            },
            { status: 400 },
          ),
        );
      },
      origin: ORIGIN,
    }),
  );
  await assert.rejects(
    client.status({ hostHealth: true, messageId: MESSAGE_ID }),
    (error) =>
      error instanceof MaiaClientError && error.code === "correlation_mismatch",
  );
  assert.equal(requests, 1);
});

void test("for an operation the registry lacks, the browser transport posts the request as it is", async () => {
  const { fetch, requests } = recordingFetch();
  await createBrowserTransport({ fetch, origin: ORIGIN })
    .request(ENVELOPE)
    .catch(() => false);
  assert.partialDeepStrictEqual(JSON.parse(requests[0]?.body ?? ""), {
    payload: {
      method: "goal.show",
      parameters: { sessionId: "session_one" },
    },
  });
});

void test("for an operation the registry lacks, the browser transport hands back the result of a method it does not know", async () => {
  const body = response({ ok: true, result: { goal: "Ship the panel" } });
  assert.partialDeepStrictEqual(
    await createBrowserTransport({
      fetch: answer(body),
      origin: ORIGIN,
    }).request(ENVELOPE),
    { payload: { result: { goal: "Ship the panel" } } },
  );
});

void test("for an operation the registry lacks, the browser transport hands back a refusal with a code of its own", async () => {
  const body = response({
    error: { code: "goal_missing", message: "No goal.", retryable: false },
    ok: false,
  });
  assert.partialDeepStrictEqual(
    await createBrowserTransport({
      fetch: answer(body),
      origin: ORIGIN,
    }).request(ENVELOPE),
    { payload: { error: { code: "goal_missing" } } },
  );
});

void test("the browser transport fails an answer that is no protocol envelope", async () => {
  await assert.rejects(
    createBrowserTransport({
      fetch: answer({ goal: "Ship the panel" }),
      origin: ORIGIN,
    }).request(ENVELOPE),
    { code: "invalid_response" },
  );
});
