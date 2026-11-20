import { describe, expect, it } from "vitest";

import { findEventKind } from "../index.js";

const payloadOf = (kind: string, payload: unknown): boolean =>
  findEventKind(kind)?.payloadSchema?.safeParse(payload).success ?? false;

describe("lifecycle event kinds", () => {
  it("registers the lifecycle kinds as public with strict payloads", () => {
    ["admission.refused", "node.started", "node.stopping"].forEach((kind) => {
      expect(findEventKind(kind)).toMatchObject({
        exposure: "public",
        maxPayloadBytes: 256,
      });
    });
    expect(payloadOf("node.started", { previousShutdown: "unclean" })).toBe(
      true,
    );
    expect(payloadOf("node.stopping", { reason: "stop" })).toBe(true);
    expect(
      payloadOf("admission.refused", {
        reasonClass: "saturated",
        scope: "session.create",
      }),
    ).toBe(true);
  });
  it("registers the memory crossing as a public kind with a strict payload", () => {
    expect(findEventKind("node.memory.changed")).toMatchObject({
      exposure: "public",
      maxPayloadBytes: 256,
      source: "node",
    });
    const crossing = {
      availablePercent: 9.5,
      level: "refuse",
      previousLevel: "warn",
      thresholdPercent: 10,
    };
    expect(payloadOf("node.memory.changed", crossing)).toBe(true);
    [
      { ...crossing, level: "critical" },
      { ...crossing, availablePercent: 101 },
      { ...crossing, availablePercent: Number.NaN },
      { ...crossing, host: "vps" },
      { level: "refuse" },
    ].forEach((payload) => {
      expect(payloadOf("node.memory.changed", payload)).toBe(false);
    });
  });
  it("rejects lifecycle payloads with unknown fields or free text", () => {
    expect(payloadOf("node.started", { previousShutdown: "crashed" })).toBe(
      false,
    );
    expect(payloadOf("node.stopping", { host: "vps", reason: "stop" })).toBe(
      false,
    );
    expect(
      payloadOf("admission.refused", {
        reasonClass: "too many sessions",
        scope: "session.create",
      }),
    ).toBe(false);
  });
});
