import { describe, expect, it } from "vitest";

import { parseSubscribe, rawDataBytes } from "./handshake.js";

describe("rawDataBytes", () => {
  it("keeps a single buffer as it is", () => {
    const data = Buffer.from("abc");

    expect(rawDataBytes(data)).toBe(data);
  });

  it("joins the fragments of a fragmented message", () => {
    expect(
      rawDataBytes([Buffer.from("ab"), Buffer.from("cd")]).toString("utf8"),
    ).toBe("abcd");
  });

  it("copies an array buffer", () => {
    const buffer = new ArrayBuffer(3);
    new Uint8Array(buffer).set([120, 121, 122]);

    expect(rawDataBytes(buffer).toString("utf8")).toBe("xyz");
  });
});

describe("parseSubscribe", () => {
  it("refuses a message that names no operation", () => {
    expect(() => parseSubscribe({})).toThrow(/operationId/u);
  });

  it("refuses a value that is not an object", () => {
    expect(() => parseSubscribe("subscribe")).toThrow();
  });
});
