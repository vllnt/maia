import { describe, expect, it } from "vitest";

import { entryOf } from "../../../testing/session-fixtures";
import { type LiveSnapshot, workspacesOf } from "../..";

import type { StartedState } from "./send";
import { noticeOf, sourceOf, workspaceIn } from "./source";
import { runningCommand } from "./testing/command";

const live: LiveSnapshot = {
  byProject: new Map([["project_one", [entryOf()]]]),
  containers: [
    { id: "workspace_labs", name: "Labs", projectIds: ["project_one"] },
  ],
  projects: [{ id: "project_one", name: "One" }],
  readAt: 1000,
};

const stay = () => {
  // The page keeps its address.
};

const partsOf = (started: StartedState) => {
  const page = runningCommand();
  return {
    ...page,
    host: {},
    live,
    nodeKey: "node_local",
    refreshSnapshot: () => {
      // No case here marks a Session read; ports.test.ts covers that read.
    },
    replace: stay,
    started,
    transcripts: [],
    unreachable: false,
  };
};

const NO_START: StartedState = { clear: stay, set: stay };

describe("workspaceIn", () => {
  it("takes the route's Workspace, and the Node's first one off a Workspace", () => {
    expect(
      workspaceIn({ kind: "workspace", workspaceId: "workspace_ops" }, live),
    ).toBe("workspace_ops");
    expect(workspaceIn(undefined, live)).toBe(workspacesOf(live)[0]?.id);
  });
});

describe("noticeOf", () => {
  it("shows the page's last refusal in the Node's words, and nothing for a refusal without words or a command that did not fail", () => {
    const { command } = runningCommand();
    expect(
      noticeOf({ ...command, state: { status: "failed", text: "No." } }),
    ).toEqual({ notice: "No." });
    expect(
      noticeOf({ ...command, state: { status: "failed", text: "" } }),
    ).toEqual({});
    expect(noticeOf(command)).toEqual({});
  });
});

describe("sourceOf", () => {
  it("reads each Workspace's data at the snapshot's clock, with every port the shell runs", () => {
    const source = sourceOf(partsOf(NO_START));
    expect(source.now).toBe(new Date(1000).toISOString());
    expect(source.nodeKey).toBe("node_local");
    expect(source.dataOf().projects.map(({ id }) => id)).toEqual([
      "project_one",
    ]);
    expect(source).not.toHaveProperty("unreachable");
    expect(source).not.toHaveProperty("notice");
    expect(source).not.toHaveProperty("started");
    const ports = [
      "archive",
      "attachments",
      "control",
      "inbox",
      "queue",
      "send",
      "sessions",
      "stop",
    ] as const;
    expect(ports.filter((port) => source[port] === undefined)).toEqual([]);
  });

  it("says the Node stopped answering, the command's refusal and the last background start", () => {
    let cleared = 0;
    const started: StartedState = {
      clear: () => {
        cleared += 1;
      },
      set: stay,
      value: {
        route: { kind: "workspace", workspaceId: "workspace_labs" },
        title: "Fix the build",
      },
    };
    const parts = partsOf(started);
    const source = sourceOf({
      ...parts,
      command: {
        ...parts.command,
        state: { status: "failed", text: "The Node refused it." },
      },
      unreachable: true,
    });
    expect(source.unreachable).toBe(true);
    expect(source.notice).toBe("The Node refused it.");
    expect(source.started?.title).toBe("Fix the build");
    source.started?.dismiss();
    expect(cleared).toBe(1);
  });
});
