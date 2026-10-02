import { describe, expect, it } from "vitest";

import { processResourcePolicy } from "../contract/index.js";

import { parsePsSnapshot } from "./ps-snapshot.js";

describe("process resource ps snapshot", () => {
  it("parses bounded cumulative CPU and resident bytes", () => {
    expect(
      parsePsSnapshot(" 101  101  2048  01:02.500\n102 101 1024 1-02:03:04"),
    ).toEqual([
      {
        cpuTimeMilliseconds: 62_500,
        processGroupId: 101,
        processId: 101,
        residentBytes: 2_097_152,
      },
      {
        cpuTimeMilliseconds: 93_784_000,
        processGroupId: 101,
        processId: 102,
        residentBytes: 1_048_576,
      },
    ]);
  });

  it("fails closed on malformed or impossible rows", () => {
    expect(() => parsePsSnapshot("101 101 invalid 00:01")).toThrow();
    expect(() => parsePsSnapshot("101 101 1 00:60")).toThrow();
    expect(() => parsePsSnapshot("101 101 9007199254740991 00:01")).toThrow();
  });

  it("rejects more rows than the sampler can retain", () => {
    const output = "1 1 1 00:01\n".repeat(
      processResourcePolicy.maximumPsRows + 1,
    );
    expect(() => parsePsSnapshot(output)).toThrow("sampler_output_limit");
  });
});
