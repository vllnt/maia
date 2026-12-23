import { describe, expect, it } from "vitest";

import { effortLabel, phaseOf } from "./offer";

describe("phaseOf", () => {
  it("reads a new Session's draft as new and every conversation the Node holds as started, messages or none", () => {
    expect(phaseOf("new")).toBe("new");
    expect(phaseOf("session")).toBe("started");
    expect(phaseOf("project")).toBe("started");
    expect(phaseOf("agent")).toBe("started");
  });
});

describe("effortLabel", () => {
  it("writes sentence case and spells out xhigh", () => {
    expect(effortLabel("medium")).toBe("Medium");
    expect(effortLabel("xhigh")).toBe("Extra high");
    expect(effortLabel("ultra")).toBe("Ultra");
  });
});
