import { describe, expectTypeOf, it } from "vitest";

import type { SessionEventWrite } from "./runtime-profile.js";

describe("a stored Session event's type", () => {
  it("admits an event type with the payload the protocol admits for it", () => {
    expectTypeOf<{
      eventPayload: { sourceTurnId: string; turnId: string };
      eventType: "turn.steered";
    }>().toExtend<SessionEventWrite>();
    expectTypeOf<{
      eventPayload: { reason: "restored" };
      eventType: "session.stopped";
    }>().toExtend<SessionEventWrite>();
  });

  it("refuses an event type or payload the event reader refuses", () => {
    expectTypeOf<{
      eventPayload: { turnId: string };
      eventType: "turn.unknown";
    }>().not.toExtend<SessionEventWrite>();
    expectTypeOf<{
      eventPayload: { turnId: string };
      eventType: "turn.steered";
    }>().not.toExtend<SessionEventWrite>();
    expectTypeOf<{
      eventPayload: { reason: "restored"; state: "failed"; turnId: string };
      eventType: "turn.failed";
    }>().not.toExtend<SessionEventWrite>();
    expectTypeOf<{
      eventPayload: { reason: "hold" };
      eventType: "session.stopped";
    }>().not.toExtend<SessionEventWrite>();
  });
});
