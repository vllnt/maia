import { Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  type LiveSnapshot,
  readSettings,
  SETTINGS_PACE,
  type SettingsReading,
} from "../..";

import { NOTHING } from "./follow";
import { settingsOf, settingsSourceOf } from "./settings";

const NOTHING_READ: SettingsReading = {
  check: Option.none(),
  connections: Option.none(),
  context: Option.none(),
  detected: Option.none(),
  node: Option.none(),
  pairings: Option.none(),
  policy: Option.none(),
  reach: Option.none(),
  webhooks: Option.none(),
};

const live: LiveSnapshot = {
  byProject: new Map(),
  containers: [
    { id: "workspace_labs", name: "Labs", projectIds: ["project_web"] },
    { id: "workspace_ops", name: "Ops", projectIds: ["project_docs"] },
  ],
  projects: [
    { id: "project_docs", name: "Docs" },
    { id: "project_web", name: "Web" },
  ],
  readAt: 1000,
};

const counts = { agents: 2, routines: 0 };

describe("settingsOf", () => {
  it("shows one Workspace's Projects among every Workspace, at the snapshot's clock", () => {
    const data = settingsOf(NOTHING_READ, live, {
      counts,
      workspaceId: "workspace_labs",
    });
    expect(data.projects).toEqual([{ id: "project_web", name: "Web" }]);
    expect(data.workspaces).toEqual([
      { id: "workspace_labs", name: "Labs" },
      { id: "workspace_ops", name: "Ops" },
    ]);
    expect(data.workspaceId).toBe("workspace_labs");
    expect(data.now).toBe(1000);
    expect(data.counts).toEqual(counts);
  });

  it("shows no Project for a Workspace the snapshot does not hold", () => {
    expect(
      settingsOf(NOTHING_READ, live, { counts, workspaceId: "workspace_gone" })
        .projects,
    ).toEqual([]);
  });
});

// The test imports the shell-data index first, as the app does, so this
// module loads inside the index's import cycle.
describe("settingsSourceOf", () => {
  it("reads the Node's settings at their pace while a Settings page is open", () => {
    const source = settingsSourceOf(true);

    expect(readSettings).toBeDefined();
    expect(source.every).toBe(SETTINGS_PACE.every);
    expect(source.wake).toBe(SETTINGS_PACE.wake);
    expect(source.onDefect).toBe("offline");
    expect(source.read).not.toBe(NOTHING);
  });

  it("reads nothing while no Settings page is open", () => {
    const source = settingsSourceOf(false);

    expect(source.every).toBe(SETTINGS_PACE.every);
    expect(source.read).toBe(NOTHING);
  });
});
