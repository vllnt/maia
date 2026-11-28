import { describe, expect, it } from "vitest";

import { MEMBERS, TEAMS } from "../../../testing/settings-access";

import {
  applyTeamAction,
  candidatesOf,
  membersOf,
  summaryText,
  teamIdOf,
  teamNameError,
  teamNoticeText,
} from "./view";

import type { Team } from "..";

const team = (id: string): Team => {
  const found = TEAMS.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`No sample team ${id}`);
  return found;
};

describe("a team", () => {
  it("lists its members in its own order", () => {
    expect(
      membersOf(team("team-mobile"), MEMBERS).map(
        ({ principal }) => principal.id,
      ),
    ).toEqual(["person-alex", "person-sam", "person-lea", "agent-release"]);
  });

  it("can take active people and Agents who are not in it, and nobody else", () => {
    const ids = candidatesOf(team("team-mobile"), MEMBERS).map(
      ({ principal }) => principal.id,
    );
    expect(ids).toContain("person-noor");
    expect(ids).not.toContain("person-sam");
    expect(ids).not.toContain("person-ines");
    expect(ids).not.toContain("invite-dana");
  });

  it("has no members when it is new", () => {
    expect(membersOf(team("team-support"), MEMBERS)).toEqual([]);
  });
});

describe("the summary line", () => {
  it("counts teams and the people and Agents in any of them once", () => {
    expect(summaryText(TEAMS)).toBe("3 teams, 7 members");
    expect(summaryText([])).toBe("0 teams, 0 members");
  });
});

describe("a team name", () => {
  it("must be there, short, and not taken", () => {
    expect(teamNameError(" ", TEAMS)).toBe("Enter a team name.");
    expect(teamNameError("x".repeat(41), TEAMS)).toBe(
      "Use 40 characters or fewer.",
    );
    expect(teamNameError("mobile", TEAMS)).toBe(
      "A team with that name exists.",
    );
    expect(teamNameError("Design", TEAMS)).toBeUndefined();
  });

  it("makes an id from the name", () => {
    expect(teamIdOf(" Design & Brand ")).toBe("team-design-brand");
  });
});

describe("an action", () => {
  it("adds a member once and removes one", () => {
    const added = applyTeamAction(TEAMS, {
      kind: "add",
      memberId: "person-noor",
      teamId: "team-mobile",
    });
    expect(added.find(({ id }) => id === "team-mobile")?.memberIds).toContain(
      "person-noor",
    );
    const twice = applyTeamAction(added, {
      kind: "add",
      memberId: "person-noor",
      teamId: "team-mobile",
    });
    expect(
      twice
        .find(({ id }) => id === "team-mobile")
        ?.memberIds.filter((id) => id === "person-noor"),
    ).toHaveLength(1);
    const removed = applyTeamAction(twice, {
      kind: "remove",
      memberId: "person-noor",
      teamId: "team-mobile",
    });
    expect(
      removed.find(({ id }) => id === "team-mobile")?.memberIds,
    ).not.toContain("person-noor");
  });

  it("creates an empty team and leaves the input as it was", () => {
    const before = JSON.stringify(TEAMS);
    const next = applyTeamAction(TEAMS, { kind: "create", name: " Design " });
    expect(next.at(-1)).toEqual({
      id: "team-design",
      memberIds: [],
      name: "Design",
    });
    expect(JSON.stringify(TEAMS)).toBe(before);
  });

  it("reports each action as kept on this page", () => {
    expect(
      teamNoticeText(TEAMS, MEMBERS, {
        kind: "add",
        memberId: "person-noor",
        teamId: "team-mobile",
      }),
    ).toBe("Added Noor Haddad to Mobile on this page only.");
    expect(
      teamNoticeText(TEAMS, MEMBERS, {
        kind: "remove",
        memberId: "person-sam",
        teamId: "team-mobile",
      }),
    ).toBe("Removed Sam Okafor from Mobile on this page only.");
    expect(
      teamNoticeText(TEAMS, MEMBERS, { kind: "create", name: "Design" }),
    ).toBe("Created the team Design on this page only.");
  });
});
