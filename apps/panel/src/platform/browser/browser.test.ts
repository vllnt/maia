import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { createNodeApiTransport } from "@maiaos/sdk/node";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { exchange } from "./browser.js";
import {
  createBrowserTransport,
  PANEL_OPERATION_PATH,
  PANEL_SESSION_HEADER,
} from "./index.js";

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

describe("the browser transport", () => {
  it("posts to the panel's operation path with the body and method of the SDK's Node API transport", async () => {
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
    expect(PANEL_OPERATION_PATH).toBe("/panel/api/operations");
    expect(fromPanel?.url.pathname).toBe(PANEL_OPERATION_PATH);
    expect(fromNode?.url.pathname).toBe("/api/v1/operations");
    expect(fromPanel?.url.origin).toBe(fromNode?.url.origin);
    expect(fromPanel?.method).toBe("POST");
    expect(fromPanel?.method).toBe(fromNode?.method);
    expect(fromPanel?.body).toBe(fromNode?.body);
    expect(fromPanel?.headers.get("content-type")).toBe(
      fromNode?.headers.get("content-type"),
    );
  });

  it("sends the cookie of its own origin and no Authorization of its own", async () => {
    const { fetch, requests } = recordingFetch();
    await statusRequest(createBrowserTransport({ fetch, origin: ORIGIN }));
    const [request] = requests;
    expect(request?.init.credentials).toBe("same-origin");
    expect(request?.headers.has("authorization")).toBe(false);
    expect(request?.headers.get(PANEL_SESSION_HEADER.name)).toBe(
      PANEL_SESSION_HEADER.value,
    );
  });

  describe("for an operation the protocol registry lacks", () => {
    const envelope = {
      kind: "request",
      messageId: MESSAGE_ID,
      payload: {
        method: "goal.show",
        parameters: { sessionId: "session_one" },
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as const;

    const response = (payload: object) => ({
      correlationId: MESSAGE_ID,
      kind: "response",
      messageId: "response_drift",
      payload,
      protocolVersion: MAIA_PROTOCOL_VERSION,
    });

    it("posts the request as it is", async () => {
      const { fetch, requests } = recordingFetch();
      await createBrowserTransport({ fetch, origin: ORIGIN })
        .request(envelope)
        .catch(() => false);
      expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({
        payload: {
          method: "goal.show",
          parameters: { sessionId: "session_one" },
        },
      });
    });

    it("hands back the result of a method it does not know", async () => {
      const body = response({ ok: true, result: { goal: "Ship the panel" } });
      await expect(
        createBrowserTransport({ fetch: answer(body), origin: ORIGIN }).request(
          envelope,
        ),
      ).resolves.toMatchObject({
        payload: { result: { goal: "Ship the panel" } },
      });
    });

    it("hands back a refusal with a code of its own", async () => {
      const body = response({
        error: { code: "goal_missing", message: "No goal.", retryable: false },
        ok: false,
      });
      await expect(
        createBrowserTransport({ fetch: answer(body), origin: ORIGIN }).request(
          envelope,
        ),
      ).resolves.toMatchObject({
        payload: { error: { code: "goal_missing" } },
      });
    });

    it("fails an answer that is no protocol envelope", async () => {
      await expect(
        createBrowserTransport({
          fetch: answer({ goal: "Ship the panel" }),
          origin: ORIGIN,
        }).request(envelope),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });
  });

  it("gives a request 30 seconds, then fails it as an unknown outcome and aborts the fetch", async () => {
    let aborted = false;
    const fetch: typeof globalThis.fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    const envelope = {
      kind: "request",
      messageId: MESSAGE_ID,
      payload: { method: "goal.show", parameters: {} },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as const;
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Effect.flip(exchange({ fetch, origin: ORIGIN }, envelope)),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("29 seconds");
        expect(fiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("2 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(error).toMatchObject({ code: "outcome_unknown" });
    expect(aborted).toBe(true);
  });
});
