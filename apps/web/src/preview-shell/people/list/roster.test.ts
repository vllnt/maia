import { describe, expect, it } from "vitest";

import type { AgentRow } from "../..";

import { principalOf, rosterOf, VIEWER_ID } from "./roster";

const scout: AgentRow = {
  id: "agent-scout",
  name: "Scout Bot",
  scope: { kind: "project", projectId: "pantry" },
  state: "working",
};

describe("rosterOf", () => {
  it("holds the operator and the Agents the Node listed, no one else", () => {
    const roster = rosterOf("node", [scout]);
    expect(roster.viewerId).toBe(VIEWER_ID);
    expect(roster.principals.map(({ id, kind }) => [id, kind])).toEqual([
      [VIEWER_ID, "person"],
      ["agent-scout", "agent"],
    ]);
  });

  it("shows a working Agent as here, with its initials", () => {
    const agent = principalOf(rosterOf("node", [scout]), "agent-scout");
    expect(agent?.presence).toBe("here");
    expect(agent?.initials).toBe("SB");
  });

  it("is the operator alone when the Node listed no Agent", () => {
    expect(rosterOf("node").principals).toHaveLength(1);
  });
});
