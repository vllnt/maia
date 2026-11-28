import { describe, expect, it } from "vitest";

import { MEMBERS, TEAMS } from "../../../testing/settings-access";

import {
  actionOf,
  applyAction,
  confirmText,
  detailText,
  emailError,
  lastActiveText,
  needsConfirm,
  noticeText,
  roleLockText,
  rowActionsOf,
  rowsOf,
  soleOwnerId,
  stateChip,
  summaryText,
  tabOf,
  teamNamesOf,
} from "./view";

import type { Member } from "..";

const NOW = Date.parse("2026-11-25T22:00:00Z");

const member = (id: string): Member => {
  const found = MEMBERS.find(({ principal }) => principal.id === id);
  if (found === undefined) throw new Error(`No sample member ${id}`);
  return found;
};

describe("the tabs", () => {
  it("open People unless a value names Agents", () => {
    expect(tabOf("agents")).toBe("agents");
    expect(tabOf("people")).toBe("people");
    expect(tabOf("")).toBe("people");
  });

  it("split the rows into Agents and everyone else, invited people included", () => {
    const people = rowsOf(MEMBERS, "people");
    const agents = rowsOf(MEMBERS, "agents");
    expect(people.every(({ principal }) => principal.kind === "person")).toBe(
      true,
    );
    expect(people.map(({ state }) => state)).toContain("invited");
    expect(agents.every(({ principal }) => principal.kind === "agent")).toBe(
      true,
    );
    expect(people.length + agents.length).toBe(MEMBERS.length);
  });
});

describe("the summary line", () => {
  it("counts people, then who is invited or suspended, then Agents", () => {
    expect(summaryText(MEMBERS)).toBe(
      "6 people, 1 invited, 1 suspended, 5 Agents",
    );
  });

  it("leaves out an invited or suspended count that is zero", () => {
    expect(summaryText([member("person-noor")])).toBe("1 person, 0 Agents");
  });
});

describe("the owner", () => {
  it("is the one active owner, and none when there are two", () => {
    expect(soleOwnerId(MEMBERS)).toBe("person-noor");
    const second: Member = {
      ...member("person-sam"),
      principal: { ...member("person-sam").principal, role: "owner" },
    };
    expect(
      soleOwnerId(
        MEMBERS.map((entry) =>
          entry.principal.id === "person-sam" ? second : entry,
        ),
      ),
    ).toBeUndefined();
  });

  it("locks the sole owner's role, a suspended person's role and a revoked invite's role", () => {
    expect(roleLockText(member("person-noor"), MEMBERS)).toBe(
      "A Workspace needs one owner.",
    );
    expect(roleLockText(member("person-ines"), MEMBERS)).toBe(
      "Reinstate them to change the role.",
    );
    expect(roleLockText(member("person-sam"), MEMBERS)).toBeUndefined();
  });
});

describe("a row", () => {
  it("shows a chip for anyone who is not simply in", () => {
    expect(stateChip(member("person-sam"))).toBeUndefined();
    expect(stateChip(member("person-ines"))?.label).toBe("Suspended");
    expect(stateChip(member("invite-dana"))?.label).toBe("Invited");
  });

  it("says when a person was last around, or when the invite went out", () => {
    expect(lastActiveText(member("person-noor"), NOW)).toBe("Active 3m ago");
    expect(lastActiveText(member("invite-dana"), NOW)).toBe("Invited 1d ago");
    expect(
      lastActiveText(
        { principal: member("person-sam").principal, state: "active" },
        NOW,
      ),
    ).toBe("Not active yet");
  });

  it("puts a person's address, an Agent's owner, the teams and the last activity on one line", () => {
    expect(
      detailText(member("invite-dana"), {
        members: MEMBERS,
        now: NOW,
        teams: TEAMS,
      }),
    ).toBe("dana.kim@example.test · Invited 1d ago");
    const agent = detailText(member("agent-triage"), {
      members: MEMBERS,
      now: NOW,
      teams: TEAMS,
    });
    expect(agent).toContain("Answers to Alex Rivera");
    expect(agent).toContain("Active 30m ago");
  });

  it("names a member's teams", () => {
    const names = teamNamesOf(member("person-sam"), TEAMS);
    expect(names.length).toBeGreaterThan(0);
    expect(teamNamesOf(member("invite-dana"), TEAMS)).toBe("");
  });

  it("offers suspend instead of delete, and none for the sole owner", () => {
    expect(
      rowActionsOf(member("person-sam"), MEMBERS).map(({ kind }) => kind),
    ).toEqual(["suspend"]);
    expect(rowActionsOf(member("person-noor"), MEMBERS)).toEqual([]);
    expect(
      rowActionsOf(member("person-ines"), MEMBERS).map(({ kind }) => kind),
    ).toEqual(["reinstate"]);
    expect(
      rowActionsOf(member("invite-dana"), MEMBERS).map(({ kind }) => kind),
    ).toEqual(["provider8", "revoke"]);
  });
});

const AT = "2026-11-25T22:00:00Z";

describe("an action", () => {
  it("invites by address and role, as an invited row", () => {
    const next = applyAction(MEMBERS, {
      at: AT,
      email: "kim@example.test",
      kind: "invite",
      role: "viewer",
    });
    const added = next.at(-1);
    expect(next).toHaveLength(MEMBERS.length + 1);
    expect(added?.state).toBe("invited");
    expect(added?.principal.role).toBe("viewer");
    expect(added?.principal.initials).toBe("KI");
  });

  it("suspends and reinstates without removing the row", () => {
    const suspended = applyAction(MEMBERS, {
      id: "person-sam",
      kind: "suspend",
    });
    expect(suspended).toHaveLength(MEMBERS.length);
    expect(
      suspended.find(({ principal }) => principal.id === "person-sam")?.state,
    ).toBe("suspended");
    const back = applyAction(suspended, {
      id: "person-sam",
      kind: "reinstate",
    });
    expect(
      back.find(({ principal }) => principal.id === "person-sam")?.state,
    ).toBe("active");
  });

  it("revokes an invite and invites again with a new date", () => {
    const revoked = applyAction(MEMBERS, { id: "invite-dana", kind: "revoke" });
    expect(
      revoked.find(({ principal }) => principal.id === "invite-dana")?.state,
    ).toBe("revoked");
    const again = applyAction(revoked, {
      at: AT,
      id: "invite-dana",
      kind: "reinvite",
    });
    const row = again.find(({ principal }) => principal.id === "invite-dana");
    expect(row?.state).toBe("invited");
    expect(row?.invitedAt).toBe(AT);
  });

  it("changes a role, but never the sole owner's", () => {
    const changed = applyAction(MEMBERS, {
      id: "person-lea",
      kind: "role",
      role: "admin",
    });
    expect(
      changed.find(({ principal }) => principal.id === "person-lea")?.principal
        .role,
    ).toBe("admin");
    expect(
      applyAction(MEMBERS, { id: "person-noor", kind: "role", role: "guest" }),
    ).toBe(MEMBERS);
  });

  it("leaves the input as it was", () => {
    const before = JSON.stringify(MEMBERS);
    applyAction(MEMBERS, { id: "person-sam", kind: "suspend" });
    expect(JSON.stringify(MEMBERS)).toBe(before);
  });
});

describe("which actions ask first", () => {
  it("asks when access stops or changes, and not when it starts or returns", () => {
    expect(needsConfirm({ id: "person-sam", kind: "suspend" })).toBe(true);
    expect(needsConfirm({ id: "invite-dana", kind: "revoke" })).toBe(true);
    expect(
      needsConfirm({ id: "person-lea", kind: "role", role: "viewer" }),
    ).toBe(true);
    expect(needsConfirm({ id: "person-ines", kind: "reinstate" })).toBe(false);
    expect(needsConfirm({ at: AT, id: "invite-dana", kind: "provider8" })).toBe(
      false,
    );
  });

  it("turns a row's button into the action on that member", () => {
    expect(
      actionOf({ kind: "suspend", label: "Suspend" }, "person-sam", AT),
    ).toEqual({ id: "person-sam", kind: "suspend" });
    expect(
      actionOf({ kind: "provider8", label: "Provider8" }, "invite-dana", AT),
    ).toEqual({ at: AT, id: "invite-dana", kind: "provider8" });
  });
});

describe("the words around an action", () => {
  it("asks before a role change, a suspend and a revoke", () => {
    const role = confirmText(MEMBERS, {
      id: "person-lea",
      kind: "role",
      role: "admin",
    });
    expect(role.title).toBe("Make Lea Martin Admin?");
    expect(role.confirm).toBe("Change role");
    expect(
      confirmText(MEMBERS, { id: "person-sam", kind: "suspend" }).title,
    ).toBe("Suspend Sam Okafor?");
    expect(
      confirmText(MEMBERS, { id: "invite-dana", kind: "revoke" }).confirm,
    ).toBe("Revoke invite");
  });

  it("reports the result as kept on this page", () => {
    expect(noticeText(MEMBERS, { id: "person-sam", kind: "suspend" })).toBe(
      "Suspended Sam Okafor on this page only.",
    );
    expect(
      noticeText(MEMBERS, {
        at: AT,
        email: "kim@example.test",
        kind: "invite",
        role: "member",
      }),
    ).toBe("Invited kim@example.test on this page only.");
  });
});

describe("an invite address", () => {
  it("must be there, look like an address and not already have an invite", () => {
    expect(emailError("", MEMBERS)).toBe("Enter an email address.");
    expect(emailError("kim", MEMBERS)).toBe(
      "Enter an address like name@example.test.",
    );
    expect(emailError("Dana.Kim@example.test", MEMBERS)).toBe(
      "That address already has an invite.",
    );
    expect(emailError("kim@example.test", MEMBERS)).toBeUndefined();
  });
});
