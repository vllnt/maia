import { Effect, Fiber } from "effect";
import { describe, expect, it, vi } from "vitest";

import { makePiRelayHttpAdapter } from "./pi-relay-http-adapter.js";

const dispatch = {
  body: "Report status.",
  commandId: "command_voice_http_relay",
  sessionId: "session_voice_http",
  workspaceId: "workspace_voice_http",
};

const receipt = {
  createdAt: "2026-09-03T00:00:00.000Z",
  delivery: "agent_turn",
  messageId: "message_voice_http",
  principalId: "maia_node",
  receiptId: "receipt_voice_http",
  schemaVersion: 1,
  sessionId: dispatch.sessionId,
  state: "queued",
  threadId: "thread_voice_http",
  workspaceId: dispatch.workspaceId,
};

const envelope = (data: unknown, requestId = dispatch.commandId) => ({
  apiVersion: "v1",
  catalogDigest: "relay-catalog-digest",
  data,
  ok: true,
  requestId,
});

const credential = {
  bearerToken: "relay-token-value-1234567890",
  sessionId: dispatch.sessionId,
  workspaceId: dispatch.workspaceId,
};

describe("authenticated Pi relay HTTP adapter", () => {
  it("sends one credential-bound exact request with matching idempotency", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify(envelope(receipt)), {
        headers: new Headers([["content-type", "application/json"]]),
        status: 200,
      }),
    );
    const adapter = makePiRelayHttpAdapter({
      acquireCredential: () => Effect.succeed(credential),
      endpoint: "http://127.0.0.1:43181",
      fetch,
    });

    await expect(
      Effect.runPromise(adapter.dispatch(dispatch)),
    ).resolves.toEqual({
      acknowledged: true,
    });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, request] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      "http://127.0.0.1:43181/api/v1/maia/session-relay",
    );
    const headers = new Headers(request?.headers);
    expect(headers.get("authorization")).toBe(
      `Bearer ${credential.bearerToken}`,
    );
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("idempotency-key")).toBe(dispatch.commandId);
    expect(JSON.parse(String(request?.body))).toEqual({
      apiVersion: "v1",
      idempotencyKey: dispatch.commandId,
      message: dispatch.body,
      requestId: dispatch.commandId,
      sessionId: dispatch.sessionId,
      workspaceId: dispatch.workspaceId,
    });
  });

  it("rejects a credential bound to another Session before network I/O", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const adapter = makePiRelayHttpAdapter({
      acquireCredential: () =>
        Effect.succeed({ ...credential, sessionId: "session_other" }),
      endpoint: "http://127.0.0.1:43181",
      fetch,
    });

    await expect(
      Effect.runPromise(adapter.dispatch(dispatch)),
    ).rejects.toMatchObject({ code: "authentication_failed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborts fetch when the owning Effect is interrupted", async () => {
    const started = Promise.withResolvers<true>();
    let observedSignal: AbortSignal | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
      (_url, request) =>
        new Promise((_resolve, reject) => {
          if (request?.signal instanceof AbortSignal)
            observedSignal = request.signal;
          observedSignal?.addEventListener(
            "abort",
            () => {
              reject(new Error("aborted"));
            },
            { once: true },
          );
          started.resolve(true);
        }),
    );
    const adapter = makePiRelayHttpAdapter({
      acquireCredential: () => Effect.succeed(credential),
      endpoint: "http://127.0.0.1:43181",
      fetch,
    });
    const fiber = Effect.runFork(adapter.dispatch(dispatch));
    await started.promise;
    await Effect.runPromise(Fiber.interrupt(fiber));

    expect(observedSignal).toBeDefined();
    expect(observedSignal?.aborted).toBe(true);
  });

  it.each([
    "https://127.0.0.1:43181",
    "http://relay.example.test:43181",
    "http://user:secret@127.0.0.1:43181",
    "not-a-url",
  ])("rejects unsafe endpoint %s", (endpoint) => {
    expect(() =>
      makePiRelayHttpAdapter({
        acquireCredential: () => Effect.succeed(credential),
        endpoint,
      }),
    ).toThrow(expect.objectContaining({ code: "configuration_invalid" }));
  });

  it("cuts off an oversized response body", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response("x".repeat(16 * 1024 + 1), { status: 200 }),
      );
    const adapter = makePiRelayHttpAdapter({
      acquireCredential: () => Effect.succeed(credential),
      endpoint: "http://127.0.0.1:43181",
      fetch,
    });

    await expect(
      Effect.runPromise(adapter.dispatch(dispatch)),
    ).rejects.toMatchObject({ code: "transport_failed" });
  });

  it("cancels a body declared over the response bound", async () => {
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(body, {
        headers: new Headers([["content-length", String(16 * 1024 + 1)]]),
        status: 200,
      }),
    );
    const adapter = makePiRelayHttpAdapter({
      acquireCredential: () => Effect.succeed(credential),
      endpoint: "http://127.0.0.1:43181",
      fetch,
    });

    await expect(
      Effect.runPromise(adapter.dispatch(dispatch)),
    ).rejects.toMatchObject({ code: "transport_failed" });
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it.each([
    envelope({ ...receipt, state: "outcome_unknown" }),
    envelope(receipt, "command_voice_stale_response"),
  ])("rejects an uncertain or mismatched relay receipt", async (response) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify(response), { status: 200 }),
      );
    const adapter = makePiRelayHttpAdapter({
      acquireCredential: () => Effect.succeed(credential),
      endpoint: "http://127.0.0.1:43181",
      fetch,
    });

    await expect(
      Effect.runPromise(adapter.dispatch(dispatch)),
    ).rejects.toMatchObject({ code: "transport_failed" });
  });
});
