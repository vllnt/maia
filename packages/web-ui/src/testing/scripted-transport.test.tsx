import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { answerWith, scriptedTransport } from "./scripted-transport.js";

const envelopeFor = (method: string, parameters: unknown = {}) => ({
  kind: "request" as const,
  messageId: `request_${method}`,
  payload: { method, parameters },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const payloadOf = async (
  node: ReturnType<typeof scriptedTransport>,
  method: string,
) => {
  const response: unknown = await node.transport.request(envelopeFor(method));
  const payload: unknown =
    typeof response === "object" && response !== null
      ? Reflect.get(response, "payload")
      : undefined;
  return payload;
};

describe("a scripted Node", () => {
  it("answers a method by name with the same reply every time", () => {
    const answer = answerWith({ "a.read": { result: { method: "a.read" } } });
    expect(answer("a.read", {})).toEqual({ result: { method: "a.read" } });
    expect(answer("a.read", {})).toEqual({ result: { method: "a.read" } });
  });

  it("answers one reply per call and repeats the last", () => {
    const answer = answerWith({
      "a.write": [{ refusal: "storage_conflict" }, { result: { ok: 1 } }],
    });
    expect(answer("a.write", {})).toEqual({ refusal: "storage_conflict" });
    expect(answer("a.write", {})).toEqual({ result: { ok: 1 } });
    expect(answer("a.write", {})).toEqual({ result: { ok: 1 } });
  });

  it("answers from the parameters and the number of the call, counted from 0", () => {
    const answer = answerWith({
      "a.write": (parameters, call) => ({ result: { call, parameters } }),
    });
    expect(answer("a.write", "first")).toEqual({
      result: { call: 0, parameters: "first" },
    });
    expect(answer("a.write", "second")).toEqual({
      result: { call: 1, parameters: "second" },
    });
  });

  it("counts the calls of each method apart", () => {
    const answer = answerWith({
      "a.read": (_parameters, call) => ({ result: { call } }),
      "b.read": (_parameters, call) => ({ result: { call } }),
    });
    answer("a.read", {});
    expect(answer("b.read", {})).toEqual({ result: { call: 0 } });
  });

  it("refuses an unscripted method as a Node without the operation does, or hands it on", () => {
    expect(answerWith({})("a.read", {})).toEqual({
      refusal: "unsupported_method",
    });
    const answer = answerWith({}, (method) => ({ result: { method } }));
    expect(answer("a.read", {})).toEqual({ result: { method: "a.read" } });
  });

  it("records each request with its message ID and parameters, and answers as scripted", async () => {
    const node = scriptedTransport(
      answerWith({
        "a.read": { result: { method: "a.read" } },
        "a.refuse": { message: "No.", refusal: "role_denied", retryable: true },
      }),
    );
    expect(await payloadOf(node, "a.read")).toEqual({
      ok: true,
      result: { method: "a.read" },
    });
    expect(await payloadOf(node, "a.refuse")).toEqual({
      error: { code: "role_denied", message: "No.", retryable: true },
      ok: false,
    });
    expect(node.calls).toEqual(["a.read", "a.refuse"]);
    expect(node.requests).toEqual([
      { messageId: "request_a.read", method: "a.read", parameters: {} },
      { messageId: "request_a.refuse", method: "a.refuse", parameters: {} },
    ]);
  });

  it("fails the transport for a Node that does not answer", async () => {
    const node = scriptedTransport(answerWith({ "a.read": { silence: true } }));
    await expect(node.transport.request(envelopeFor("a.read"))).rejects.toThrow(
      "did not answer",
    );
  });
});
