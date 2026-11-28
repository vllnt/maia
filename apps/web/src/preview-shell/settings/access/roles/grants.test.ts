import { describe, expect, it } from "vitest";

import { MEMBERS } from "../../../testing/settings-access";

import {
  changesOf,
  holdersLines,
  holdersOf,
  impactText,
  initialGrants,
  isGranted,
  isLocked,
  toggleGrant,
} from "./grants";

describe("the grants", () => {
  it("start with the defaults of each role", () => {
    const grants = initialGrants();
    expect(isGranted(grants, "owner", "security-policy")).toBe(true);
    expect(isGranted(grants, "admin", "security-policy")).toBe(false);
    expect(isGranted(grants, "member", "sessions-start")).toBe(true);
    expect(isGranted(grants, "viewer", "sessions-start")).toBe(false);
  });

  it("flip a cell, and never the owner's", () => {
    const grants = initialGrants();
    const flipped = toggleGrant(grants, "viewer", "sessions-start");
    expect(isGranted(flipped, "viewer", "sessions-start")).toBe(true);
    expect(isGranted(grants, "viewer", "sessions-start")).toBe(false);
    expect(
      isGranted(
        toggleGrant(flipped, "viewer", "sessions-start"),
        "viewer",
        "sessions-start",
      ),
    ).toBe(false);
    expect(isLocked("owner")).toBe(true);
    expect(toggleGrant(grants, "owner", "sessions-start")).toBe(grants);
  });

  it("list the cells that differ, by role", () => {
    const saved = initialGrants();
    const draft = toggleGrant(
      toggleGrant(saved, "viewer", "sessions-start"),
      "admin",
      "billing-limits",
    );
    expect(
      changesOf(saved, draft).map(
        ({ granted, permission, role }) =>
          `${role}:${permission.id}:${String(granted)}`,
      ),
    ).toEqual(["admin:billing-limits:true", "viewer:sessions-start:true"]);
    expect(changesOf(saved, saved)).toEqual([]);
  });
});

describe("who holds a role", () => {
  it("counts active people and Agents, and leaves out a suspended person", () => {
    expect(holdersOf("member", MEMBERS)).toEqual({ agents: 5, people: 2 });
    expect(holdersOf("viewer", MEMBERS)).toEqual({ agents: 0, people: 0 });
    expect(holdersOf("owner", MEMBERS)).toEqual({ agents: 0, people: 1 });
  });

  it("says it in words, with Agents only when there are some", () => {
    expect(holdersLines("member", MEMBERS)).toEqual(["2 people", "5 Agents"]);
    expect(holdersLines("owner", MEMBERS)).toEqual(["1 person"]);
  });
});

describe("the sentence before a save", () => {
  it("counts the people and Agents of every role the change touches", () => {
    const saved = initialGrants();
    const draft = toggleGrant(
      toggleGrant(saved, "member", "goals-edit"),
      "admin",
      "usage-read",
    );
    expect(impactText(changesOf(saved, draft), MEMBERS)).toBe(
      "This changes access for 3 people and 5 Agents. 2 permission changes on 2 roles.",
    );
  });

  it("uses the singular for one", () => {
    const saved = initialGrants();
    const draft = toggleGrant(saved, "admin", "usage-read");
    expect(impactText(changesOf(saved, draft), MEMBERS)).toBe(
      "This changes access for 1 person and 0 Agents. 1 permission change on 1 role.",
    );
  });
});
