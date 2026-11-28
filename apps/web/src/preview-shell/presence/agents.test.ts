import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../testing/workspace";

import { agentPresenceOf } from "./agents";

import { EMPTY_DATA } from "..";

const idsIn = (projectId?: string) =>
  agentPresenceOf(PREVIEW_DATA, projectId).map(({ id }) => id);

describe("agentPresenceOf", () => {
  it("lists Agents alone: no person or Team comes from anywhere", () => {
    const kinds = new Set(
      agentPresenceOf(PREVIEW_DATA).map(({ kind }) => kind),
    );
    expect([...kinds]).toEqual(["agent"]);
  });

  it("keeps the Agents linked to the Project", () => {
    expect(idsIn("harbor")).toEqual(
      expect.arrayContaining(["agent-release", "agent-budget"]),
    );
    expect(idsIn("harbor")).not.toContain("agent-store-text");
    expect(idsIn("pantry")).toContain("agent-store-text");
  });

  it("is empty for data with no Agents, so the strip reads Just you here", () => {
    expect(agentPresenceOf(EMPTY_DATA)).toEqual([]);
  });
});
