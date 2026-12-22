import { describe, expect, it } from "vitest";

import { resourceShortage } from "./resources.js";

const report = (values: Record<string, string>): string =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

const healthy = {
  ["cpus"]: "12",
  ["load_1m"]: "3.5",
  ["mem_available_kib"]: "20000000",
  ["mem_total_kib"]: "47000000",
};

describe("the resource check before an update", () => {
  it("lets a host with memory and CPU to spare update", () => {
    expect(resourceShortage(report(healthy))).toBeUndefined();
  });

  it("waits when less than a tenth of the memory is available", () => {
    expect(
      resourceShortage(
        report({ ...healthy, ["mem_available_kib"]: "4000000" }),
      ),
    ).toBe("only 9% of the memory is available");
  });

  it("waits when no memory is available, because zero is a measurement", () => {
    expect(
      resourceShortage(report({ ...healthy, ["mem_available_kib"]: "0" })),
    ).toBe("only 0% of the memory is available");
  });

  it("reads an empty CPU count as not reported", () => {
    expect(
      resourceShortage(report({ ...healthy, ["cpus"]: "", ["load_1m"]: "90" })),
    ).toBeUndefined();
  });

  it("waits when the load is above two per CPU", () => {
    expect(resourceShortage(report({ ...healthy, ["load_1m"]: "29.4" }))).toBe(
      "the load is 29.4 on 12 CPUs",
    );
  });

  it("does not hold back an update for a number the host did not report", () => {
    expect(resourceShortage("")).toBeUndefined();
    expect(resourceShortage(report({ ["load_1m"]: "90" }))).toBeUndefined();
  });
});
