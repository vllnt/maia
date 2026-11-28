import { describe, expect, it } from "vitest";

import { projectHref, screenOf, settingsHref, workspaceHref } from "./route";

const W = "/preview/w/maia-labs";

describe("screenOf", () => {
  it.each([
    [`${W}/p/pantry`, "pantry"],
    [`${W}/p/pantry/agents`, "pantry"],
    [`${W}/p/pantry/settings`, "pantry"],
    [`${W}/p/pantry/s/new`, "pantry"],
    [`${W}/p/pantry/s/pantry-sync`, "pantry"],
  ])("reads %s as a Project screen", (path, projectId) => {
    expect(screenOf(path)).toEqual({ kind: "project", projectId });
  });

  it.each([
    W,
    `${W}/goals`,
    `${W}/goals/goal-1`,
    `${W}/routines`,
    `${W}/agents`,
    `${W}/agents/agent-release`,
    `${W}/new`,
  ])("reads %s as a Workspace screen", (path) => {
    expect(screenOf(path)).toEqual({ kind: "workspace" });
  });

  it("reads Settings and its pages as Settings", () => {
    expect(screenOf("/preview/settings")).toEqual({ kind: "settings" });
    expect(screenOf("/preview/settings/node")).toEqual({ kind: "settings" });
  });

  it("ignores a trailing slash, a query and a fragment", () => {
    expect(screenOf(`${W}/p/pantry/?panel=settings#top`)).toEqual({
      kind: "project",
      projectId: "pantry",
    });
  });

  it("decodes an escaped Project id and survives a malformed escape", () => {
    expect(screenOf(`${W}/p/field%20notes`)).toEqual({
      kind: "project",
      projectId: "field notes",
    });
    expect(screenOf(`${W}/p/100%`)).toEqual({
      kind: "project",
      projectId: "100%",
    });
  });

  it.each(["/", "/preview", "/preview/w", "/elsewhere/w/maia-labs", ""])(
    "reads %j as another screen",
    (path) => {
      expect(screenOf(path)).toEqual({ kind: "other" });
    },
  );

  it("treats a Project marker without an id as a Workspace page", () => {
    expect(screenOf(`${W}/p`)).toEqual({ kind: "workspace" });
  });
});

describe("hrefs", () => {
  it("builds Workspace and Project addresses with escaped ids", () => {
    expect(workspaceHref("maia-labs")).toBe(W);
    expect(workspaceHref("client work")).toBe("/preview/w/client%20work");
    expect(projectHref("maia-labs", "pantry")).toBe(`${W}/p/pantry`);
  });

  it("builds the Settings list and one of its pages", () => {
    expect(settingsHref()).toBe("/preview/settings");
    expect(settingsHref("providers")).toBe("/preview/settings/providers");
  });
});
