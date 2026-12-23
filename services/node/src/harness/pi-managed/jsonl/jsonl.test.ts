import { MANAGED_PI_WORKER_MAX_OUTPUT_BYTES } from "@maiaos/agent/managed-worker/protocol";
import { describe, expect, it } from "vitest";

import { ManagedPiWorkerEventDecoder } from "./jsonl.js";

const initialized = {
  protocolVersion: 1,
  requestId: "request-1",
  type: "initialized",
  workerSessionId: "worker-1",
} as const;

const encodeEvent = (): string => `${JSON.stringify(initialized)}\n`;
const bytes = (value: string): Uint8Array => Buffer.from(value, "utf8");

const expectFailureCode = (operation: () => unknown, code: string): void => {
  try {
    operation();
    throw new Error("Expected managed Pi framing to fail.");
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
};

describe("managed Pi strict event framing", () => {
  it("decodes fragmented and coalesced LF records", () => {
    const decoder = new ManagedPiWorkerEventDecoder();
    const encoded = encodeEvent();
    expect(decoder.accept(bytes(encoded.slice(0, 7)))).toEqual([]);
    expect(decoder.accept(bytes(encoded.slice(7)))).toEqual([initialized]);
    expect(decoder.accept(bytes(encoded + encoded))).toEqual([
      initialized,
      initialized,
    ]);
    decoder.finish();
  });

  it("rejects CRLF, empty, malformed UTF-8, and unterminated records", () => {
    expectFailureCode(
      () => new ManagedPiWorkerEventDecoder().accept(bytes("{}\r\n")),
      "frame_invalid",
    );
    expectFailureCode(
      () => new ManagedPiWorkerEventDecoder().accept(bytes("\n")),
      "frame_invalid",
    );
    expectFailureCode(
      () =>
        new ManagedPiWorkerEventDecoder().accept(
          Uint8Array.from([195, 40, 10]),
        ),
      "frame_invalid",
    );
    const decoder = new ManagedPiWorkerEventDecoder();
    decoder.accept(bytes("{}"));
    expectFailureCode(() => {
      decoder.finish();
    }, "frame_invalid");
  });

  it("decodes private reads through the same framing and enforces their 1 KiB bound", () => {
    const request = {
      method: "session.show",
      requestId: "read_1",
      schemaVersion: "maia.agent-worker-operation/v1",
    };
    const record = JSON.stringify(request).padEnd(1024, " ");
    const decoder = new ManagedPiWorkerEventDecoder();
    expect(decoder.accept(bytes(record.slice(0, 19)))).toEqual([]);
    expect(
      decoder.accept(bytes(`${record.slice(19)}\n${encodeEvent()}`)),
    ).toEqual([request, initialized]);
    expectFailureCode(
      () => new ManagedPiWorkerEventDecoder().accept(bytes(`${record} \n`)),
      "frame_invalid",
    );
    expectFailureCode(
      () =>
        new ManagedPiWorkerEventDecoder().accept(
          bytes(`${JSON.stringify({ ...request, actorId: "forged" })}\n`),
        ),
      "frame_invalid",
    );
  });

  it("rejects records beyond the output bound", () => {
    const decoder = new ManagedPiWorkerEventDecoder();
    expectFailureCode(
      () =>
        decoder.accept(bytes("x".repeat(MANAGED_PI_WORKER_MAX_OUTPUT_BYTES))),
      "frame_too_large",
    );
  });
});
