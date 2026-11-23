import { createLocalNodeClient } from "@maiaos/sdk";
import { createNodeApiTransport } from "@maiaos/sdk/node";
import { describe, expect, it } from "vitest";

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
});
