import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_ID, type Route } from "../../../preview-shell";
import { live } from "../testing/assemble-fixture";

import type { LiveContainer, LiveSnapshot } from "./snapshot";
import { standInPathOf } from "./workspaces";

describe("standInPathOf", () => {
  const webContainer: LiveContainer = {
    id: "container_web",
    name: "Web",
    projectIds: ["project_web"],
  };
  const documentsContainer: LiveContainer = {
    id: "container_docs",
    name: "Docs",
    projectIds: ["project_docs"],
  };
  const containers: readonly LiveContainer[] = [
    webContainer,
    documentsContainer,
  ];
  const homeRoute: Route = {
    kind: "workspace",
    workspaceId: DEFAULT_WORKSPACE_ID,
  };

  it("stays put while the stand-in Workspace still exists, and redirects once real Workspaces replace it", () => {
    // First snapshot before container.index.list answers keeps the stand-in Workspace.
    expect(standInPathOf(live, homeRoute)).toBeUndefined();
    // Loose Projects keep the stand-in Workspace too.
    expect(
      standInPathOf({ ...live, containers: [webContainer] }, homeRoute),
    ).toBeUndefined();
    // Once real Workspaces cover every Project, the stand-in disappears and the route moves cleanly.
    const settled: LiveSnapshot = { ...live, containers };
    expect(standInPathOf(settled, homeRoute)).toBe("/preview/w/container_web");
    expect(
      standInPathOf(settled, {
        kind: "session",
        projectId: "project_docs",
        sessionId: "session_home",
        workspaceId: DEFAULT_WORKSPACE_ID,
      }),
    ).toBe("/preview/w/container_docs/p/project_docs/s/session_home");
    // A real unknown Workspace or non-Workspace route stays put.
    expect(
      standInPathOf(settled, { kind: "workspace", workspaceId: "missing" }),
    ).toBeUndefined();
    expect(standInPathOf(settled, { kind: "settings" })).toBeUndefined();
  });
});
