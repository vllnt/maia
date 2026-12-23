import { describe, expect, it } from "vitest";

import {
  decodeApply,
  decodePause,
  decodePolicyChange,
  decodeRollback,
} from "./decode.js";

describe("decodePause", () => {
  it("reads a pause with or without a reason", () => {
    expect(decodePause('{"reason":"maintenance"}')).toEqual({
      reason: "maintenance",
    });
    expect(decodePause("{}")).toEqual({});
  });

  it("refuses text that is not JSON or has a wrong field", () => {
    expect(() => decodePause("not json")).toThrow();
    expect(() => decodePause('{"reason":1}')).toThrow();
  });
});

describe("decodeRollback", () => {
  it("needs both the node and the version to go back from", () => {
    expect(decodeRollback('{"from":"1.0.0","node":"node_a"}')).toEqual({
      from: "1.0.0",
      node: "node_a",
    });
    expect(() => decodeRollback('{"from":"1.0.0"}')).toThrow();
  });
});

describe("decodeApply", () => {
  it("needs the node and both versions", () => {
    const stored = '{"from":"1.0.0","node":"node_a","to":"1.1.0"}';
    expect(decodeApply(stored)).toEqual({
      from: "1.0.0",
      node: "node_a",
      to: "1.1.0",
    });
    expect(() => decodeApply('{"from":"1.0.0","node":"node_a"}')).toThrow();
  });
});

describe("decodePolicyChange", () => {
  it("refuses a policy change without a value", () => {
    expect(() => decodePolicyChange("{}")).toThrow();
  });
});
