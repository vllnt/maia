import { describe, expect, it } from "vitest";

import {
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  processHostMessageType,
} from "./contract.js";
import { encodeProcessHostFrame } from "./frame.js";
import { ProcessHostFrameParser } from "./frame-parser.js";

const maximumFrameBytes =
  PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES;
const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 3);

const frameWith = (text: string): Buffer =>
  encodeProcessHostFrame({
    nonce,
    payload: Buffer.from(text),
    type: processHostMessageType.launch,
  });

const expectReason = (run: () => unknown, reason: string): void => {
  expect(run).toThrow(
    expect.objectContaining({ name: "ProcessHostProtocolError", reason }),
  );
};

describe("process-host frame parser", () => {
  it("returns one frame for an exact chunk", () => {
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    const frame = frameWith("one");

    expect(parser.push(frame)).toEqual([frame]);
    expect(() => {
      parser.finish();
    }).not.toThrow();
  });

  it("waits for the rest of a split frame and then returns it whole", () => {
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    const frame = frameWith("split across chunks");

    expect(parser.push(frame.subarray(0, 20))).toEqual([]);
    expect(parser.push(frame.subarray(20, 60))).toEqual([]);
    expect(parser.push(frame.subarray(60))).toEqual([frame]);
  });

  it("splits coalesced frames and keeps a trailing partial frame", () => {
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    const first = frameWith("first");
    const second = frameWith("second");
    const third = frameWith("third");

    expect(
      parser.push(Buffer.concat([first, second, third.subarray(0, 10)])),
    ).toEqual([first, second]);
    expect(parser.push(third.subarray(10))).toEqual([third]);
  });

  it("hands each serialized frame to the consumer in order", () => {
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    const accepted: Buffer[] = [];
    const first = frameWith("a");
    const second = frameWith("b");

    parser.pushOwnedSerialized(first, (frame) => accepted.push(frame));
    parser.pushOwnedSerialized(Buffer.concat([first, second]), (frame) =>
      accepted.push(frame),
    );

    expect(accepted).toEqual([first, first, second]);
  });

  it("refuses to finish while a partial frame is retained", () => {
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    parser.push(frameWith("cut short").subarray(0, 30));

    expectReason(() => {
      parser.finish();
    }, "frame_invalid");
  });

  it.each([
    {
      name: "a bound below the largest frame",
      run: () => new ProcessHostFrameParser(maximumFrameBytes - 1),
    },
    {
      name: "a bound that is not an integer",
      run: () => new ProcessHostFrameParser(Number.NaN),
    },
    {
      name: "an empty chunk",
      run: () =>
        new ProcessHostFrameParser(maximumFrameBytes).push(Buffer.alloc(0)),
    },
    {
      name: "a chunk that pushes pending bytes over the bound",
      run: () => {
        const parser = new ProcessHostFrameParser(maximumFrameBytes);
        const partial = Buffer.alloc(maximumFrameBytes - 1);
        partial.writeUInt32BE(PROCESS_HOST_MAX_PAYLOAD_BYTES, 12);
        parser.push(partial);
        parser.push(Buffer.alloc(2));
      },
    },
    {
      name: "a header that announces an impossible payload",
      run: () => {
        const header = Buffer.alloc(PROCESS_HOST_FRAME_HEADER_BYTES);
        header.writeUInt32BE(PROCESS_HOST_MAX_PAYLOAD_BYTES + 1, 12);
        new ProcessHostFrameParser(maximumFrameBytes).push(header);
      },
    },
  ])("refuses $name", ({ run }) => {
    expectReason(run, "frame_limit");
  });
});
