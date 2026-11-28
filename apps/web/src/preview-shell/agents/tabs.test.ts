import { describe, expect, it } from "vitest";

import { agentTabHrefOf, agentTabOf } from "./tabs";

describe("an Agent's settings parts, from the address", () => {
  it("reads the part a ?tab= names, Configuration otherwise", () => {
    expect(agentTabOf("routines")).toBe("routines");
    expect(agentTabOf("usage")).toBe("usage");
    expect(agentTabOf()).toBe("configuration");
    expect(agentTabOf("nope")).toBe("configuration");
  });

  it("addresses Configuration as the bare page and the others by ?tab=", () => {
    expect(agentTabHrefOf("ws 1", "a1", "configuration")).toBe(
      "/preview/w/ws%201/agents/a1/settings",
    );
    expect(agentTabHrefOf("ws1", "a1", "activity")).toBe(
      "/preview/w/ws1/agents/a1/settings?tab=activity",
    );
  });
});
