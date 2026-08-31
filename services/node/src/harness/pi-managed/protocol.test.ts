import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { decodeManagedPiWorkerEvent } from "./protocol.js";

describe("managed Pi worker protocol", () => {
  it("decodes exact bounded worker events", async () => {
    const event = await Effect.runPromise(
      decodeManagedPiWorkerEvent(
        '{"protocolVersion":1,"requestId":"request-1","type":"initialized","workerSessionId":"worker-1"}',
      ),
    );
    expect(event).toEqual({
      protocolVersion: 1,
      requestId: "request-1",
      type: "initialized",
      workerSessionId: "worker-1",
    });
  });

  it("maps malformed or excess worker data to frame_invalid", async () => {
    const failure = await Effect.runPromise(
      decodeManagedPiWorkerEvent(
        '{"requestId":"request-1","type":"shutdown.complete","extra":true}',
      ).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({ code: "frame_invalid" });
  });
});
