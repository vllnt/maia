import { describe, expect, it } from "vitest";

import { createRuntimeSchema } from "../runtime-schema/index.js";

import {
  createProtocolEnvelopeSchema,
  createSuccessEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAIA_SUPPORTED_PROTOCOL_VERSIONS,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  protocolErrorCodeSchema,
  protocolErrorSchema,
  protocolIdentifierSchema,
  protocolIncompatibility,
  protocolMessageKindSchema,
  protocolRequestEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
  protocolVersionSchema,
  servedProtocolVersion,
} from "./envelope.js";

const readyPayloadSchema = createRuntimeSchema((input: unknown) => {
  if (input !== "ready") throw new Error("payload must be ready");
  return input;
});

describe("protocol envelope primitives", () => {
  it("pins the single supported protocol version", () => {
    expect(MAIA_PROTOCOL_VERSION).toBe("maia.protocol/v1alpha1");
    expect(protocolVersionSchema.parse(MAIA_PROTOCOL_VERSION)).toBe(
      MAIA_PROTOCOL_VERSION,
    );
    expect(protocolVersionSchema.safeParse("maia.protocol/v1").success).toBe(
      false,
    );
  });

  it("serves a window of versions that ends with the current one", () => {
    expect(MAIA_SUPPORTED_PROTOCOL_VERSIONS.at(-1)).toBe(MAIA_PROTOCOL_VERSION);
    MAIA_SUPPORTED_PROTOCOL_VERSIONS.forEach((version) => {
      expect(protocolVersionSchema.parse(version)).toBe(version);
      expect(protocolIncompatibility({ protocolVersion: version })).toBe(
        undefined,
      );
    });
    expect(PROTOCOL_INCOMPATIBLE_ERROR_CODE).toBe("protocol_incompatible");
    expect(
      protocolErrorCodeSchema.parse(PROTOCOL_INCOMPATIBLE_ERROR_CODE),
    ).toBe(PROTOCOL_INCOMPATIBLE_ERROR_CODE);
  });

  it("refuses a version outside the window and names both sides", () => {
    const window = ["maia.protocol/v1alpha1", "maia.protocol/v1alpha2"];
    window.forEach((version) => {
      expect(
        protocolIncompatibility({ protocolVersion: version }, window),
      ).toBeUndefined();
    });
    ["maia.protocol/v1", "maia.protocol/v2"].forEach((claimed) => {
      const refusal = protocolIncompatibility(
        { protocolVersion: claimed },
        window,
      );
      expect(refusal?.claimed).toBe(claimed);
      expect(refusal?.message).toContain(claimed);
      expect(refusal?.message).toContain(window.join(", "));
      expect(refusal?.message).toMatch(/update/iu);
    });
  });

  it("carries the refused request's message ID only when it is well formed", () => {
    const claimed = "maia.protocol/v2";
    expect(
      protocolIncompatibility({
        messageId: "request_01",
        protocolVersion: claimed,
      })?.messageId,
    ).toBe("request_01");
    ["bad id", 7, undefined].forEach((messageId) => {
      expect(
        protocolIncompatibility({ messageId, protocolVersion: claimed }),
      ).toEqual({
        claimed,
        message: expect.stringContaining(claimed) as unknown,
      });
    });
  });

  it("leaves a body without a well-formed version claim to the schema", () => {
    [
      undefined,
      JSON.parse("null") as unknown,
      "maia.protocol/v2",
      {},
      { protocolVersion: 2 },
      { protocolVersion: JSON.parse("null") as unknown },
      { protocolVersion: "" },
      { protocolVersion: "other.protocol/v2" },
      { protocolVersion: "maia.protocol/v2\nforged: line" },
      { protocolVersion: `maia.protocol/${"v".repeat(40)}` },
    ].forEach((body) => {
      expect(protocolIncompatibility(body)).toBeUndefined();
    });
  });

  it("names the version a request claims only when the window serves it", () => {
    const window = ["maia.protocol/v1alpha1", "maia.protocol/v1alpha2"];
    window.forEach((version) => {
      expect(servedProtocolVersion({ protocolVersion: version }, window)).toBe(
        version,
      );
    });
    expect(
      servedProtocolVersion({ protocolVersion: MAIA_PROTOCOL_VERSION }),
    ).toBe(MAIA_PROTOCOL_VERSION);
    [
      { protocolVersion: "maia.protocol/v1" },
      { protocolVersion: "maia.protocol/v2" },
      { protocolVersion: 2 },
      { protocolVersion: "other.protocol/v1alpha1" },
      {},
      "maia.protocol/v1alpha1",
      JSON.parse("null") as unknown,
      undefined,
    ].forEach((body) => {
      expect(servedProtocolVersion(body, window)).toBeUndefined();
    });
  });

  it("serves or refuses a well-formed claim, never both", () => {
    const window = ["maia.protocol/v1alpha1", "maia.protocol/v1alpha2"];
    [...window, "maia.protocol/v1", "maia.protocol/v2"].forEach((claimed) => {
      const body = { protocolVersion: claimed };
      const served = servedProtocolVersion(body, window);
      const refused = protocolIncompatibility(body, window);
      expect(served === undefined).toBe(refused !== undefined);
    });
  });

  it("bounds identifiers by pattern and length", () => {
    ["a", "message_01", "run:01.step-2", "A".repeat(128)].forEach((id) => {
      expect(protocolIdentifierSchema.parse(id)).toBe(id);
    });
    ["", "_leading", "-leading", "has space", "a/b", "A".repeat(129)].forEach(
      (id) => {
        expect(protocolIdentifierSchema.safeParse(id).success).toBe(false);
      },
    );
  });

  it("accepts only the request, response and event message kinds", () => {
    ["request", "response", "event"].forEach((kind) => {
      expect(protocolMessageKindSchema.parse(kind)).toBe(kind);
    });
    expect(protocolMessageKindSchema.safeParse("notification").success).toBe(
      false,
    );
  });

  it("bounds structured error codes and messages", () => {
    expect(protocolErrorCodeSchema.parse("not_supported")).toBe(
      "not_supported",
    );
    ["", "NotSupported", "not supported", "a".repeat(65)].forEach((code) => {
      expect(protocolErrorCodeSchema.safeParse(code).success).toBe(false);
    });
    const error = { code: "busy", message: "m", retryable: true };
    expect(protocolErrorSchema.parse(error)).toEqual(error);
    expect(
      protocolErrorSchema.safeParse({ ...error, message: "" }).success,
    ).toBe(false);
    expect(
      protocolErrorSchema.safeParse({ ...error, message: "m".repeat(1025) })
        .success,
    ).toBe(false);
  });

  it("names what is full only on a saturated error", () => {
    const saturated = {
      code: "saturated",
      message: "m",
      retryable: true,
    } as const;
    ["admission", "account"].forEach((saturation) => {
      expect(protocolErrorSchema.parse({ ...saturated, saturation })).toEqual({
        ...saturated,
        saturation,
      });
    });
    expect(
      protocolErrorSchema.safeParse({ ...saturated, saturation: "disk" })
        .success,
    ).toBe(false);
    expect(
      protocolErrorSchema.safeParse({
        code: "busy",
        message: "m",
        retryable: true,
        saturation: "admission",
      }).success,
    ).toBe(false);
  });

  it("names the host resource on a host saturation, always and only there", () => {
    const host = {
      code: "saturated",
      message: "m",
      retryable: true,
      saturation: "host",
    } as const;
    ["cpu", "disk", "memory"].forEach((resource) => {
      expect(protocolErrorSchema.parse({ ...host, resource })).toEqual({
        ...host,
        resource,
      });
    });
    const refused = [
      host,
      { ...host, resource: "network" },
      { ...host, resource: "disk", saturation: "admission" },
      { ...host, resource: "disk", saturation: "account" },
      { code: "saturated", message: "m", resource: "disk", retryable: true },
      { ...host, code: "busy" },
      { ...host, code: "busy", resource: "disk" },
    ].map((error) => protocolErrorSchema.safeParse(error).success);
    expect(refused).toEqual(refused.map(() => false));
  });
});

describe("protocol envelope schemas", () => {
  const metadata = {
    messageId: "message_01",
    protocolVersion: MAIA_PROTOCOL_VERSION,
  } as const;

  it("parses the payload with the supplied payload parser", () => {
    const schema = createProtocolEnvelopeSchema(readyPayloadSchema);
    expect(
      schema.parse({
        ...metadata,
        correlationId: "message_00",
        kind: "event",
        payload: "ready",
      }),
    ).toEqual({
      ...metadata,
      correlationId: "message_00",
      kind: "event",
      payload: "ready",
    });
    const failure = schema.safeParse({
      ...metadata,
      kind: "event",
      payload: "stopped",
    });
    expect(failure.success).toBe(false);
    if (!failure.success)
      expect(String(failure.error)).toMatch(/payload must be ready/u);
  });

  it("keeps request and success envelopes distinct", () => {
    const request = { ...metadata, kind: "request", payload: { any: 1 } };
    expect(protocolRequestEnvelopeSchema.parse(request)).toEqual(request);
    expect(
      protocolRequestEnvelopeSchema.safeParse({ ...request, kind: "event" })
        .success,
    ).toBe(false);

    const success = {
      ...metadata,
      kind: "response",
      payload: { ok: true, result: "done" },
    };
    expect(protocolSuccessEnvelopeSchema.parse(success)).toEqual(success);
    expect(
      protocolSuccessEnvelopeSchema.safeParse({
        ...success,
        payload: { ok: false, result: "done" },
      }).success,
    ).toBe(false);
  });

  it("parses success results with the supplied result parser", () => {
    const schema = createSuccessEnvelopeSchema(readyPayloadSchema);
    const envelope = {
      ...metadata,
      kind: "response",
      payload: { ok: true, result: "ready" },
    };
    expect(schema.parse(envelope)).toEqual(envelope);
    expect(
      schema.safeParse({
        ...envelope,
        payload: { ok: true, result: "stopped" },
      }).success,
    ).toBe(false);
  });
});
