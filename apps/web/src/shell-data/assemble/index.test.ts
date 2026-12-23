import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_ID } from "../../preview-shell";
import { withoutSessions } from "../../preview-shell/attention";
import { panelOf } from "../../preview-shell/frame";
import { inboxItemsOf } from "../../preview-shell/inbox";
import { notificationsOf, unreadCountOf } from "../../preview-shell/topbar";
import { entryOf } from "../../testing/session-fixtures";
import { agentRecordOf, FIXTURE_AT } from "../testing/records";

import { attentionOf, shellDataOf } from "./assemble";
import {
  type LiveContainer,
  type LiveSnapshot,
  workspacesOf,
} from "./snapshot";
import {
  child,
  home,
  inboxItem,
  live,
  manager,
  NOW,
  sessionListsOf,
  started,
  workspaceId,
} from "./testing/assemble-fixture";

describe("workspacesOf", () => {
  const studio: LiveContainer = {
    id: "container_studio",
    name: "Studio",
    projectIds: ["project_web"],
  };

  it("uses the Node's open attention items and links them to their own Workspace", () => {
    const finished = inboxItem(
      `inbox_${"a".repeat(32)}`,
      "finished_session",
      "session_started",
    );
    const attention = attentionOf({
      ...live,
      containers: [studio],
      inbox: [
        finished,
        { ...finished, itemId: `inbox_${"b".repeat(32)}`, state: "settled" },
      ],
    });
    expect(attention).toEqual([
      expect.objectContaining({
        body: "Finished",
        href: "/preview/w/container_studio/p/project_web/s/session_started",
        id: `inbox:${finished.itemId}:${finished.revision}`,
      }),
    ]);
    expect(attentionOf(live)).toBeUndefined();
    // A snoozed Session's item counts in no tab title, badge or notification.
    const snoozed = entryOf({
      ...started.session,
      snoozedUntil: "2026-12-08T13:00:00.000Z",
    });
    expect(
      attentionOf({
        ...live,
        byProject: new Map([["project_web", [manager, child, home, snoozed]]]),
        containers: [studio],
        inbox: [finished],
      }),
    ).toEqual([]);
  });

  it("shows an unloaded Session's attention item in the default Workspace Inbox", () => {
    const item = inboxItem(
      `inbox_${"c".repeat(32)}`,
      "finished_session",
      "session_older",
    );
    const snapshot = { ...live, containers: [studio], inbox: [item] };
    expect(attentionOf(snapshot)?.[0]?.sessionId).toBe("session_older");
    expect(shellDataOf(snapshot, studio.id).inbox).toMatchObject([
      { id: item.itemId },
    ]);
  });

  it("gives each Workspace the Node's Inbox items of its own Sessions, and every Workspace a bot's proposal", () => {
    const withInbox: LiveSnapshot = {
      ...live,
      containers: [studio],
      inbox: [
        inboxItem(
          `inbox_${"a".repeat(32)}`,
          "finished_session",
          "session_started",
        ),
        inboxItem(`inbox_${"b".repeat(32)}`, "confirmation"),
      ],
    };
    const ids = (workspaceId: string) =>
      (shellDataOf(withInbox, workspaceId).inbox ?? []).map(({ id }) => id);
    expect(ids("container_studio")).toEqual([
      `inbox_${"a".repeat(32)}`,
      `inbox_${"b".repeat(32)}`,
    ]);
    expect(ids(DEFAULT_WORKSPACE_ID)).toEqual([`inbox_${"b".repeat(32)}`]);
    expect(shellDataOf(withInbox, "container_studio").inboxUnread).toBe(2);
    expect(shellDataOf(live, DEFAULT_WORKSPACE_ID)).not.toHaveProperty("inbox");
  });

  it("is the one Workspace standing for the Node while the Node has no container", () => {
    expect(workspacesOf(live).map(({ id }) => id)).toEqual([
      DEFAULT_WORKSPACE_ID,
    ]);
  });

  it("lists the Node's containers, and the Node's Workspace for the Projects in none", () => {
    expect(workspacesOf({ ...live, containers: [studio] })).toEqual([
      studio,
      {
        id: DEFAULT_WORKSPACE_ID,
        name: "Workspace",
        projectIds: ["project_docs"],
      },
    ]);
    const both = { ...studio, projectIds: ["project_web", "project_docs"] };
    expect(workspacesOf({ ...live, containers: [both] })).toEqual([both]);
  });

  it("shows each container's own Projects, and none for an id the Node does not have", () => {
    const withStudio = { ...live, containers: [studio] };
    expect(
      shellDataOf(withStudio, "container_studio").projects.map(({ id }) => id),
    ).toEqual(["project_web"]);
    expect(
      shellDataOf(withStudio, DEFAULT_WORKSPACE_ID).projects.map(
        ({ id }) => id,
      ),
    ).toEqual(["project_docs"]);
    expect(shellDataOf(withStudio, "container_gone").projects).toEqual([]);
  });

  it("counts what waits on the person in each Workspace, the shown one too, so the switcher's badges agree with each rail", () => {
    const asking = entryOf({
      id: "session_asking",
      projectId: "project_docs",
      prompt: {
        approvalId: "approval_asking",
        expiresAt: FIXTURE_AT,
        kind: "question",
      },
      status: "question",
    });
    const failed = entryOf({
      failure: { code: "worker_start_failed", message: "Crashed." },
      id: "session_failed",
      projectId: "project_web",
      state: "failed",
      status: "error",
    });
    const waiting: LiveSnapshot = {
      ...live,
      byProject: new Map([
        ["project_docs", [asking]],
        ["project_web", [manager, child, home, started, failed]],
      ]),
      containers: [studio],
    };
    expect(shellDataOf(waiting, "container_studio").workspaces).toEqual([
      { id: "container_studio", name: "Studio", needsYou: 1 },
      { id: DEFAULT_WORKSPACE_ID, name: "Workspace", needsYou: 1 },
    ]);
    expect(
      shellDataOf({ ...live, containers: [] }, DEFAULT_WORKSPACE_ID).workspaces,
    ).toEqual([{ id: DEFAULT_WORKSPACE_ID, name: "Workspace" }]);
  });

  it("counts nothing in a Workspace whose Sessions are done or idle, and the failed Session in the other one (the live Docs and Web fixtures)", () => {
    const quiet: LiveContainer = {
      id: "container_docs",
      name: "Docs fixture",
      projectIds: ["project_docs"],
    };
    const failing: LiveContainer = {
      id: "container_web",
      name: "Web fixture",
      projectIds: ["project_web"],
    };
    const fixtures: LiveSnapshot = {
      ...live,
      byProject: new Map([
        [
          "project_docs",
          [
            entryOf({
              id: "session_answer",
              latestTurnState: "completed",
              projectId: "project_docs",
              status: "done",
              title: "Answer the question",
            }),
            entryOf({
              id: "session_plan",
              projectId: "project_docs",
              state: "idle",
              status: "idle",
              title: "Approve the plan",
            }),
            entryOf({
              id: "session_thread",
              latestTurnState: "completed",
              projectId: "project_docs",
              status: "done",
              title: "Docs thread",
            }),
          ],
        ],
        [
          "project_web",
          [
            entryOf({
              id: "session_flaky",
              latestTurnState: "failed",
              projectId: "project_web",
              status: "error",
              title: "Fix the flaky test",
            }),
            entryOf({
              id: "session_review",
              latestTurnState: "completed",
              projectId: "project_web",
              status: "done",
              title: "Review the pull request",
            }),
            entryOf({
              id: "session_docs",
              projectId: "project_web",
              state: "idle",
              status: "idle",
              title: "Update the docs",
            }),
          ],
        ],
      ]),
      containers: [quiet, failing],
    };
    const shown = shellDataOf(fixtures, "container_docs");
    expect(shown.inboxUnread).toBe(0);
    expect(inboxItemsOf(shown, "container_docs")).toEqual([]);
    expect(shown.workspaces).toEqual([
      { id: "container_docs", name: "Docs fixture" },
      { id: "container_web", name: "Web fixture", needsYou: 1 },
    ]);
  });

  it("gives each Workspace one count: its badge seen from another Workspace, its rail Inbox row, its switcher row and its Inbox page agree, and a held Session leaves all of the shown Workspace's counts", () => {
    const failed = entryOf({
      failure: { code: "worker_start_failed", message: "Crashed." },
      id: "session_failed",
      projectId: "project_web",
      state: "failed",
      status: "error",
    });
    const asking = entryOf({
      id: "session_asking",
      projectId: "project_web",
      prompt: {
        approvalId: "approval_asking",
        expiresAt: FIXTURE_AT,
        kind: "question",
      },
      status: "question",
    });
    const waiting: LiveSnapshot = {
      ...live,
      byProject: new Map([
        ["project_docs", []],
        ["project_web", [manager, child, home, started, failed, asking]],
      ]),
      containers: [studio],
    };
    const counts = (hidden: ReadonlySet<string>) => {
      const shown = withoutSessions(
        shellDataOf(waiting, "container_studio"),
        hidden,
      );
      const items = inboxItemsOf(shown, "container_studio");
      return {
        bell: unreadCountOf(
          notificationsOf(items, {
            href: "/inbox",
            nameOf: (id) => id,
            now: FIXTURE_AT,
          }),
        ),
        inbox: items.length,
        questions: items.filter(({ kind }) => kind === "question").length,
        rail: shown.inboxUnread,
        switcherRow: shown.workspaces?.find(
          ({ id }) => id === "container_studio",
        )?.needsYou,
      };
    };
    const badge = shellDataOf(waiting, DEFAULT_WORKSPACE_ID).workspaces?.find(
      ({ id }) => id === "container_studio",
    )?.needsYou;
    expect(badge).toBe(2);
    expect(counts(new Set())).toEqual({
      bell: 2,
      inbox: 2,
      questions: 1,
      rail: 2,
      switcherRow: 2,
    });
    expect(counts(new Set(["session_failed"]))).toEqual({
      bell: 1,
      inbox: 1,
      questions: 1,
      rail: 1,
      switcherRow: 1,
    });
  });
});

describe("shellDataOf in live mode", () => {
  it("lists only the Node's Sessions in every Session list", () => {
    const data = shellDataOf(
      {
        ...live,
        agents: [
          {
            ...agentRecordOf({ homeSessionId: "session_home" }),
            projectId: "project_web",
          },
        ],
      },
      workspaceId,
    );
    const nodeIds = new Set([
      "session_child",
      "session_home",
      "session_started",
    ]);
    const lists = sessionListsOf(data);
    expect(lists.flat().filter(({ id }) => !nodeIds.has(id))).toEqual([]);
    expect(
      panelOf(data, { kind: "goals", workspaceId })
        .sessions.map(({ id }) => id)
        .toSorted(),
    ).toEqual([...nodeIds].toSorted());
    expect(data.looseSessions).toBeUndefined();
  });

  it("shows empty Session lists when the Node holds no Sessions, never the sample's", () => {
    const data = shellDataOf(
      {
        byProject: new Map([["project_web", []]]),
        projects: [{ id: "project_web", name: "Web fixture" }],
        readAt: NOW,
      },
      workspaceId,
    );
    expect(sessionListsOf(data).flat()).toEqual([]);
  });

  it("lists a Project's Agents from the Node, and none when the Node has none", () => {
    const triage = agentRecordOf({ homeSessionId: "session_home" });
    const data = shellDataOf(
      { ...live, agents: [{ ...triage, projectId: "project_web" }] },
      workspaceId,
    );
    expect(
      data.projects.map(({ agents }) => agents?.map(({ id }) => id)),
    ).toEqual([["agent_triage"], []]);
  });
});
