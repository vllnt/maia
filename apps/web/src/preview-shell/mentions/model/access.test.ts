import { describe, expect, it } from "vitest";

import { SAMPLE_DIRECTORY } from "../../testing/directory";
import { rosterOf, SAMPLE_VIEWER_ID } from "../../testing/roster";

import { canSee, viewerOf } from "./access";
import type { Viewer } from "./model";

const LABS = "maia-labs";
const WORKSPACES = ["personal", LABS, "client-work"].map((id) => rosterOf(id));

const viewer = (
  role: Viewer["memberships"][number]["role"],
  teamIds: readonly string[] = [],
  principalId = "p",
): Viewer => ({
  memberships: [{ role, workspaceId: LABS }],
  principalId,
  teamIds,
});

const payroll = {
  project: SAMPLE_DIRECTORY.accessOf(LABS, "payroll"),
  workspaceId: LABS,
};
const pantry = {
  project: SAMPLE_DIRECTORY.accessOf(LABS, "pantry"),
  workspaceId: LABS,
};

describe("canSee", () => {
  it("hides everything in a Workspace the viewer is not a member of", () => {
    expect(canSee(viewer("member"), { workspaceId: "elsewhere" })).toBe(false);
  });

  it("shows a Workspace-visible Project to members but not to guests without a grant", () => {
    const harbor = {
      project: SAMPLE_DIRECTORY.accessOf(LABS, "harbor"),
      workspaceId: LABS,
    };
    expect(canSee(viewer("member"), harbor)).toBe(true);
    expect(canSee(viewer("viewer"), harbor)).toBe(true);
    expect(canSee(viewer("guest"), harbor)).toBe(false);
    expect(canSee(viewer("guest", [], "person-jun"), pantry)).toBe(true);
  });

  it("opens a private Project to its members, their Teams and the owner alone", () => {
    expect(canSee(viewer("admin"), payroll)).toBe(false);
    expect(canSee(viewer("member", [], "person-noor"), payroll)).toBe(true);
    expect(canSee(viewer("viewer", ["team-finance"]), payroll)).toBe(true);
    expect(canSee(viewer("owner"), payroll)).toBe(true);
  });
});

describe("viewerOf", () => {
  it("reads the sample viewer's roles and Teams from the rosters", () => {
    const alex = viewerOf(SAMPLE_VIEWER_ID, WORKSPACES);
    expect(alex.memberships).toEqual([
      { role: "owner", workspaceId: "personal" },
      { role: "member", workspaceId: LABS },
      { role: "owner", workspaceId: "client-work" },
    ]);
    expect(alex.teamIds).toEqual(["team-mobile"]);
    expect(canSee(alex, payroll)).toBe(false);
  });

  it("gives the Finance Team's members the private Project", () => {
    expect(canSee(viewerOf("person-ines", WORKSPACES), payroll)).toBe(true);
  });
});
