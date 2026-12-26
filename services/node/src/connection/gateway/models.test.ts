import { Effect, Redacted } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  type FakeGateway,
  type FakeGatewayOptions,
  startFakeGateway,
} from "../../testing/network/index.js";

import { gatewayHttpClientLayer, makeGatewayModelsService } from "./models.js";

const KEY = "gw_models_key_0123456789";
let gateway: FakeGateway | undefined;

afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
});

const list = async (options: FakeGatewayOptions) => {
  gateway = await startFakeGateway(options);
  const { baseUrl } = gateway;
  return Effect.runPromise(
    makeGatewayModelsService().pipe(
      Effect.flatMap((service) =>
        service.list({
          baseUrl,
          connectionId: "connection_gw",
          key: Redacted.make(KEY),
        }),
      ),
      Effect.provide(gatewayHttpClientLayer),
    ),
  );
};

const reply = (value: unknown, status = 200) => ({
  models: { body: JSON.stringify(value), status },
});

describe("gateway model list", () => {
  it("reads the OpenAI form with the key in the auth headers", async () => {
    await expect(
      list(
        reply({
          data: [
            { id: "anthropic/claude-sonnet-4.5", object: "model" },
            { id: "openai/gpt-5", object: "model" },
            { id: "openai/gpt-5", object: "model" },
            { id: "bad id with spaces", object: "model" },
            { object: "model" },
          ],
          object: "list",
        }),
      ),
    ).resolves.toEqual({
      connectionId: "connection_gw",
      format: "openai",
      method: "connection.models.list",
      models: [{ id: "anthropic/claude-sonnet-4.5" }, { id: "openai/gpt-5" }],
      omitted: 3,
      truncated: false,
    });
    expect(gateway?.requests).toEqual([
      {
        authorization: `Bearer ${KEY}`,
        body: "",
        method: "GET",
        path: "/v1/models",
        xApiKey: KEY,
      },
    ]);
  });

  it("reads the Anthropic form with display names", async () => {
    await expect(
      list(
        reply({
          data: [
            {
              ["display_name"]: "Claude Sonnet 4.5",
              id: "claude-sonnet-4-5",
              type: "model",
            },
          ],
          ["has_more"]: false,
        }),
      ),
    ).resolves.toMatchObject({
      format: "anthropic",
      models: [{ displayName: "Claude Sonnet 4.5", id: "claude-sonnet-4-5" }],
    });
  });

  it("bounds the list and reports what it dropped", async () => {
    const data = Array.from({ length: 600 }, (_, index) => ({
      id: `model-${String(index)}`,
    }));
    const listed = await list(reply({ data }));
    expect(listed.models).toHaveLength(512);
    expect(listed.truncated).toBe(true);
  });

  it("fails closed on a refused key, an error status, a bad body or an oversized one", async () => {
    await expect(list(reply({}, 401))).rejects.toMatchObject({
      code: "authentication_failed",
    });
    await gateway?.close();
    await expect(list(reply({}, 500))).rejects.toMatchObject({
      code: "transport_failed",
    });
    await gateway?.close();
    await expect(
      list({ models: { body: "not json", status: 200 } }),
    ).rejects.toMatchObject({ code: "frame_invalid" });
    await gateway?.close();
    await expect(
      list({
        models: {
          body: JSON.stringify({ data: [], pad: "x".repeat(1024 * 1024) }),
          status: 200,
        },
      }),
    ).rejects.toMatchObject({ code: "frame_too_large" });
  });

  it("never follows a redirect with the key", async () => {
    await expect(
      list({
        models: { body: "", location: "/v1/elsewhere", status: 307 },
      }),
    ).rejects.toMatchObject({ code: "transport_failed" });
    expect(gateway?.requests.map((request) => request.path)).toEqual([
      "/v1/models",
    ]);
  });

  it("never puts the key in its errors", async () => {
    const failure: unknown = await list(reply({}, 403)).catch(
      (error: unknown) => error,
    );
    expect(JSON.stringify(failure)).not.toContain(KEY);
    expect(String(failure)).not.toContain(KEY);
  });
});
