import { Option } from "effect";
import { describe, expect, it } from "vitest";

import type { Command } from "../../../host";
import type { LiveSnapshot, SettingsReading } from "../..";
import type { Fork } from "../../control";

import { type PartsInputs, partsOf, usageLevelsOf } from "./parts";

const nothing = () => {
  // A test page runs nothing.
};

const command: Command<unknown> = {
  reset: nothing,
  run: nothing,
  state: { status: "idle" },
};

const fork: Fork = () => nothing;

const live: LiveSnapshot = {
  byProject: new Map(),
  containers: [
    { id: "workspace_labs", name: "Labs", projectIds: ["project_web"] },
  ],
  projects: [{ id: "project_web", name: "Web" }],
  readAt: 1000,
};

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

const inputsOf = (over: Partial<PartsInputs>): PartsInputs => ({
  command,
  fork,
  host: {},
  replace: nothing,
  route: undefined,
  sourceReads: {
    historyFind: undefined,
    nodeKey: "node_local",
    refresh: nothing,
    refreshSnapshot: nothing,
    transcripts: [],
    unreachable: false,
  },
  started: { clear: nothing, set: nothing },
  status: "loading",
  submissions: new WeakMap(),
  ...over,
});

describe("partsOf", () => {
  it("gives where the shell stands, and the first read's failure, until the Node answers", () => {
    expect(partsOf(inputsOf({}))).toEqual({ status: "loading" });
    const failure = { retry: nothing, text: "The Node is offline." };
    expect(partsOf(inputsOf({ failure, status: "failed" }))).toEqual({
      failure,
      status: "failed",
    });
  });

  it("gives every source over the Node's answer, at its clock", () => {
    const parts = partsOf(inputsOf({ live, status: "ready" }));
    expect(parts.status).toBe("ready");
    expect(parts.now).toBe(new Date(1000).toISOString());
    expect(parts.source?.nodeKey).toBe("node_local");
    expect(parts.goals?.canUpdate).toBe(true);
    expect(parts.usage?.readAt).toBe(1000);
    expect(parts).not.toHaveProperty("settings");
  });

  it("gives the settings once a Settings page read them, and no task update where the host sends none", () => {
    const parts = partsOf(
      inputsOf({
        live,
        reading: NOTHING_READ,
        status: "ready",
        taskUpdates: false,
      }),
    );
    expect(parts.settings?.workspaceId).toBe("workspace_labs");
    expect(parts.goals?.canUpdate).toBe(false);
  });
});

describe("usageLevelsOf", () => {
  it("reads the usage levels at the snapshot's clock", () => {
    expect(usageLevelsOf(live).readAt).toBe(1000);
  });
});
