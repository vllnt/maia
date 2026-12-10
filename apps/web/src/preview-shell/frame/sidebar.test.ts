import { describe, expect, it } from "vitest";

import {
  appPathOf,
  backToAppHrefOf,
  isAppPath,
  sidebarContextOf,
} from "./sidebar";

describe("the sidebar's context, from the address", () => {
  it("shows the Workspace rail by default", () => {
    expect(sidebarContextOf([])).toEqual({ kind: "workspace" });
    expect(sidebarContextOf(["w", "ws1"])).toEqual({ kind: "workspace" });
    expect(sidebarContextOf(["w", "ws1", "p", "p1"])).toEqual({
      kind: "workspace",
    });
    expect(sidebarContextOf(["w", "ws1", "agents", "a1"])).toEqual({
      kind: "workspace",
    });
    expect(sidebarContextOf(["onboarding"])).toEqual({ kind: "workspace" });
  });

  it("shows the Settings sections under the Settings address", () => {
    expect(sidebarContextOf(["settings"])).toEqual({ kind: "settings" });
    expect(sidebarContextOf(["settings", "node"])).toEqual({
      kind: "settings",
      section: "node",
    });
    // A machine's page belongs to the Machines section.
    expect(sidebarContextOf(["settings", "machines", "m%201"])).toEqual({
      kind: "settings",
      section: "machines",
    });
  });

  it("shows an Agent's settings tabs on its settings page alone", () => {
    expect(
      sidebarContextOf(["w", "ws%201", "agents", "a1", "settings"]),
    ).toEqual({ agentId: "a1", kind: "agent-settings", workspaceId: "ws 1" });
    expect(sidebarContextOf(["w", "ws1", "agents", "a1", "s", "s1"])).toEqual({
      kind: "workspace",
    });
    expect(
      sidebarContextOf(["w", "ws1", "agents", "a1", "settings", "x"]),
    ).toEqual({ kind: "workspace" });
  });
});

describe("Back to app", () => {
  it("returns to the last Workspace page this browser showed", () => {
    expect(backToAppHrefOf("/preview/w/ws1/p/p1", "ws2")).toBe(
      "/preview/w/ws1/p/p1",
    );
  });

  it("falls back to the open Workspace's home, then the preview's start", () => {
    expect(backToAppHrefOf(undefined, "ws 1")).toBe("/preview/w/ws%201");
    expect(backToAppHrefOf()).toBe("/preview");
    expect(backToAppHrefOf(undefined, "")).toBe("/preview");
  });

  it("never returns to Settings or a path outside the Workspace pages", () => {
    expect(backToAppHrefOf("/preview/settings/node", "ws1")).toBe(
      "/preview/w/ws1",
    );
    expect(backToAppHrefOf("https://example.com/preview/w/ws1", "ws1")).toBe(
      "/preview/w/ws1",
    );
    expect(backToAppHrefOf("/preview/w//evil", "ws1")).toBe("/preview/w/ws1");
    expect(backToAppHrefOf("/preview/w/", "ws1")).toBe("/preview/w/ws1");
  });

  it("remembers Workspace pages by their path", () => {
    expect(appPathOf(["w", "ws1", "tasks"])).toBe("/preview/w/ws1/tasks");
    expect(isAppPath(appPathOf(["w", "ws1", "tasks"]))).toBe(true);
    expect(isAppPath(appPathOf(["settings", "node"]))).toBe(false);
    expect(isAppPath(appPathOf([]))).toBe(false);
  });
});
