import { describe, expect, it } from "vitest";

import { leasedPortsEnvironment } from "./environment.js";
import { DEFAULT_PORT_LEASE_RANGE, parsePortLeaseRange } from "./policy.js";

describe("port range configuration", () => {
  it("defaults above common dev ports when unset", () => {
    expect(parsePortLeaseRange()).toEqual({
      end: 41_999,
      start: 41_000,
    });
    expect(parsePortLeaseRange(" ")).toBe(DEFAULT_PORT_LEASE_RANGE);
  });

  it("accepts an ascending unprivileged range and rejects anything else", () => {
    expect(parsePortLeaseRange("42000-42099")).toEqual({
      end: 42_099,
      start: 42_000,
    });
    expect(parsePortLeaseRange("5000-5000")).toEqual({
      end: 5000,
      start: 5000,
    });
    [
      "80-90",
      "1000-2000",
      "42099-42000",
      "42000-70000",
      "42000:42099",
      "42000-",
      "40000-49999",
      "forty",
    ].forEach((value) => {
      expect(parsePortLeaseRange(value)).toBeUndefined();
    });
  });
});

describe("launch environment", () => {
  it("adds MAIA_PORTS for held ports and nothing for none", () => {
    expect(leasedPortsEnvironment([])).toEqual({});
    expect(leasedPortsEnvironment([41_001, 41_002])).toEqual({
      ["MAIA_PORTS"]: "41001,41002",
    });
  });
});
