import { createElement } from "react";

import { sessionPermissionModes } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_WORKSPACE_ID,
  type PreviewData,
  type Route,
} from "../../preview-shell";
import { withoutSessions } from "../../preview-shell/attention";
import { Conversation } from "../../preview-shell/conversation";
import type { PickerOffer } from "../../preview-shell/conversation/picker";
import { panelOf } from "../../preview-shell/frame";
import { inboxItemsOf } from "../../preview-shell/inbox";
import { notificationsOf, unreadCountOf } from "../../preview-shell/topbar";
import { entryOf } from "../../testing/session-fixtures";
import {
  snapshotOf,
  usageResult,
  windowOf,
} from "../../testing/usage-fixtures";
import { OWNER_LABEL } from "../rows";
import { agentRecordOf, FIXTURE_AT, routineOf } from "../testing/records";

import {
  attentionOf,
  type LiveContainer,
  type LiveSnapshot,
  shellDataOf,
  standInPathOf,
  workspacesOf,
} from "./assemble";
import { heldThroughBusy, shownTranscripts } from "./read";

const NOW = Date.parse(FIXTURE_AT);

const manager = entryOf({
  executor: {
    connectionId: "connection_one",
    effort: "high",
    kind: EXECUTOR_IDS.codex,
  },
  id: "session_manager",
  labels: { [OWNER_LABEL]: "operator" },
  projectId: "project_web",
  status: "working",
});
const child = entryOf({
  id: "session_child",
  parentSessionId: "session_manager",
  projectId: "project_web",
  status: "idle",
});
const home = entryOf({
  id: "session_home",
  projectId: "project_web",
  status: "idle",
});
const started = entryOf({
  id: "session_started",
  parentSessionId: "session_home",
  projectId: "project_web",
  status: "done",
});

const live: LiveSnapshot = {
  byProject: new Map([
    ["project_docs", []],
    ["project_web", [manager, child, home, started]],
  ]),
  projects: [
    { id: "project_web", name: "Web fixture" },
    { id: "project_docs", name: "Docs fixture" },
  ],
  readAt: NOW,
};

const inboxItem = (
  itemId: string,
  kind: "confirmation" | "finished_session",
  sessionId?: string,
) => ({
  createdAt: FIXTURE_AT,
  itemId,
  kind,
  principalId: "actor_local_user",
  revision: "1",
  schemaVersion: "maia.inbox/v1" as const,
  ...(sessionId === undefined ? {} : { sessionId }),
  state: "open" as const,
  updatedAt: FIXTURE_AT,
});

describe("shellDataOf", () => {
  it("holds the Node's parts alone: no Assistant, Agents, Routines, usage or picker the Node did not give", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID);
    expect(data.projects.map(({ name }) => name)).toEqual([
      "Web fixture",
      "Docs fixture",
    ]);
    expect(data.workspaces, "a refused index invents no Workspace").toEqual([
      { id: DEFAULT_WORKSPACE_ID, name: "Workspaces not readable" },
    ]);
    expect(
      shellDataOf({ ...live, containers: [] }, DEFAULT_WORKSPACE_ID).workspaces,
    ).toEqual([{ id: DEFAULT_WORKSPACE_ID, name: "Workspace" }]);
    expect(data.assistant).toBeUndefined();
    expect(data.agents).toBeUndefined();
    expect(data.routines).toBeUndefined();
    expect(data.projects[0]?.agents).toBeUndefined();
    expect(
      shellDataOf({ ...live, agents: [], routines: [] }, DEFAULT_WORKSPACE_ID),
    ).toMatchObject({ agents: [], routines: [] });
    expect(data.usage).toEqual([]);
    expect(data.pickerOptions).toBeUndefined();
    expect(data.panelTools).toBeUndefined();
    expect(data.inboxUnread).toBe(0);
  });

  it("marks the Agents, Routines and Sessions the Node holds more of than the pages read, so no count reads short", () => {
    expect(shellDataOf(live, DEFAULT_WORKSPACE_ID).more).toBeUndefined();
    // Routines run past per Project: this Workspace's Projects count, no other's.
    expect(
      shellDataOf(
        { ...live, more: { routines: new Set(["project_web", "elsewhere"]) } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toEqual({ routines: true, routinesIn: ["project_web"] });
    expect(
      shellDataOf(
        { ...live, more: { routines: new Set(["elsewhere"]) } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toBeUndefined();
    expect(
      shellDataOf(
        { ...live, more: { agents: true, sessions: new Set(["project_web"]) } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toEqual({ agents: true, sessions: true });
    expect(
      shellDataOf(
        { ...live, more: { sessions: new Set() } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toBeUndefined();
  });

  it("names each Session's tool groups and MCP servers in its picker, and none it did not choose", () => {
    const chosen = entryOf({
      id: "session_set",
      mcpServers: ["echo"],
      projectId: "project_web",
      status: "idle",
      tools: ["board"],
    });
    const data = shellDataOf(
      { ...live, byProject: new Map([["project_web", [chosen, home]]]) },
      DEFAULT_WORKSPACE_ID,
    );
    expect(data.pickers?.session_set).toMatchObject({
      mcpServers: ["echo"],
      tools: ["board"],
    });
    expect(data.pickers?.session_home).not.toHaveProperty("tools");
    expect(data.pickers?.session_home).not.toHaveProperty("mcpServers");
  });

  it("gives a Project's chat its manager's turn, picker and children", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID, [
      {
        messages: [{ index: 0, role: "user", text: "Plan", truncated: false }],
        running: false,
        sessionId: "session_manager",
      },
    ]);
    expect(data.turns?.project_web).toEqual({ kind: "working" });
    // A Codex Session takes a new model and effort from its next turn; one with no vendor executor takes neither.
    expect(data.pickers?.project_web).toEqual({
      changeable: { effort: true, model: true },
      connectionId: manager.session.executor?.connectionId,
      effort: "high",
      executor: EXECUTOR_IDS.codex,
      model: "",
      revision: manager.session.revision,
    });
    expect(data.pickers?.session_child).not.toHaveProperty("changeable");
    expect(data.conversations.project_web?.map(({ id }) => id)).toEqual([
      "msg-0",
      "child-session_child",
    ]);
    expect(data.conversations.project_docs).toBeUndefined();
    expect(data.projects[0]?.sessions.map(({ id }) => id).toSorted()).toEqual([
      "session_child",
      "session_home",
      "session_started",
    ]);
  });

  it("gives a conversation its queue, the running turn's id and how its read went, under the Project too", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID, [
      {
        activeTurnId: "turn_live",
        messages: [],
        queue: [{ id: "turn_q", revision: "1", text: "Then the docs" }],
        running: true,
        sessionId: "session_manager",
      },
      {
        fault: "denied",
        messages: [],
        running: false,
        sessionId: "session_home",
      },
    ]);
    expect(data.turns?.session_manager).toEqual({
      kind: "working",
      turnId: "turn_live",
    });
    expect(data.queues?.project_web).toEqual([
      { id: "turn_q", revision: "1", text: "Then the docs" },
    ]);
    expect(new Map(Object.entries(data.transcriptReads ?? {}))).toEqual(
      new Map([["session_home", "failed"]]),
    );
  });

  it("marks a busy read as refreshing, never as failed", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID, [
      {
        fault: "busy",
        messages: [],
        running: false,
        sessionId: "session_manager",
      },
    ]);
    expect(new Map(Object.entries(data.transcriptReads ?? {}))).toEqual(
      new Map([
        ["project_web", "refreshing"],
        ["session_manager", "refreshing"],
      ]),
    );
  });

  it("marks a Session with a history as loading before its first read answers, and busy when the Node turned that read away, never as having no messages", () => {
    const loading = shellDataOf(
      live,
      DEFAULT_WORKSPACE_ID,
      shownTranscripts(undefined, "session_home", true),
    );
    expect(loading.transcriptReads?.session_home).toBe("loading");
    const busy = shellDataOf(
      live,
      DEFAULT_WORKSPACE_ID,
      shownTranscripts(
        heldThroughBusy(undefined, "session_home"),
        "session_home",
        true,
      ),
    );
    expect(busy.transcriptReads?.session_home).toBe("busy");
    // A Session the Node holds no history for yet is empty, and says so.
    expect(shownTranscripts(undefined, "session_home", false)).toEqual([]);
  });

  it("shows the Node's Agents, Routines and usage when it gave them", () => {
    const data = shellDataOf(
      {
        ...live,
        agents: [
          {
            ...agentRecordOf({ homeSessionId: "session_home" }),
            projectId: "project_web",
          },
        ],
        routines: [routineOf({ event: "session.ended" })],
        usage: [
          usageResult("work", snapshotOf([windowOf({ usedPercent: 40 })])),
        ],
      },
      DEFAULT_WORKSPACE_ID,
    );
    expect(data.agents?.map(({ id }) => id)).toEqual(["agent_triage"]);
    expect(data.agentSessions?.agent_triage?.map(({ id }) => id)).toEqual([
      "session_started",
    ]);
    expect(data.usage.map(({ percent }) => percent)).toEqual([40]);
    expect(data.pickerOptions?.executors.map(({ id }) => id)).toEqual([
      EXECUTOR_IDS.claudeCode,
    ]);
  });

  it("offers a gateway's listed models in the picker", () => {
    const gateway = usageResult("gw", snapshotOf([]));
    const data = shellDataOf(
      {
        ...live,
        models: new Map([["connection_gw", ["m-1"]]]),
        usage: [
          {
            ...gateway,
            connection: { ...gateway.connection, executor: "gateway" },
          },
        ],
      },
      DEFAULT_WORKSPACE_ID,
    );
    expect(data.pickerOptions?.executors).toEqual([
      expect.objectContaining({
        id: "gateway",
        label: "AI gateway",
        models: ["m-1"],
      }),
    ]);
  });

  it.each([0, 1])(
    "shows a Session the Node runs with no containment on the host, never in the sandbox (%i messages)",
    (count) => {
      const host = entryOf({
        containment: "none",
        executor: {
          connectionId: "connection_one",
          kind: EXECUTOR_IDS.claudeCode,
        },
        id: "session_host",
        permission: "plan",
        projectId: "project_web",
        status: "idle",
      });
      // The live shell adds the Node's offer, with the protocol's permission modes, to each Workspace's data.
      const offer: PickerOffer = {
        executors: [
          {
            efforts: [],
            glyph: "alpha",
            id: EXECUTOR_IDS.claudeCode,
            label: "Claude Code",
            models: [],
            permissions: sessionPermissionModes(EXECUTOR_IDS.claudeCode),
          },
        ],
        worktrees: true,
      };
      const assembled = shellDataOf(
        { ...live, byProject: new Map([["project_web", [host]]]) },
        DEFAULT_WORKSPACE_ID,
        [
          {
            messages: Array.from({ length: count }, (_, index) => ({
              index,
              role: "user" as const,
              text: "Plan",
              truncated: false,
            })),
            running: false,
            sessionId: "session_host",
          },
        ],
      );
      const data = { ...assembled, pickerOptions: offer };
      const html = renderToStaticMarkup(
        createElement(Conversation, {
          data,
          onSend: () => {
            // The render test sends nothing.
          },
          show: { kind: "session", sessionId: "session_host" },
        }),
      );
      // The host mark's own title names the sandbox it leaves; the claim of a sandbox is the chip and the trigger's name.
      expect(html).not.toMatch(/>sandbox<|· sandbox/u);
      expect(html).toContain("on the host, Plan only. Change model and effort");
      expect(html).toContain("on the host, Plan only");
      expect(data.pickers?.session_host).toMatchObject({
        containment: "none",
        permission: "plan",
      });
    },
  );

  it("claims no sandbox for a Session the Node holds with no containment and no messages", () => {
    const held = entryOf({
      executor: {
        connectionId: "connection_one",
        kind: EXECUTOR_IDS.claudeCode,
      },
      id: "session_held",
      projectId: "project_web",
      status: "idle",
    });
    const offer: PickerOffer = {
      executors: [
        {
          efforts: [],
          glyph: "alpha",
          id: EXECUTOR_IDS.claudeCode,
          label: "Claude Code",
          models: [],
          permissions: sessionPermissionModes(EXECUTOR_IDS.claudeCode),
        },
      ],
      worktrees: true,
    };
    const assembled = shellDataOf(
      { ...live, byProject: new Map([["project_web", [held]]]) },
      DEFAULT_WORKSPACE_ID,
      [{ messages: [], running: false, sessionId: "session_held" }],
    );
    const html = renderToStaticMarkup(
      createElement(Conversation, {
        data: { ...assembled, pickerOptions: offer },
        onSend: () => {
          // The render test sends nothing.
        },
        show: { kind: "session", sessionId: "session_held" },
      }),
    );
    expect(html).not.toMatch(/>sandbox<|· sandbox/u);
    expect(html).not.toContain("On the host");
    expect(assembled.pickers?.session_held).not.toHaveProperty("containment");
  });
});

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

const workspaceId = DEFAULT_WORKSPACE_ID;

/** Every route whose right panel lists Sessions, for the Projects and Agents in `data`. */
const panelRoutesOf = (data: PreviewData): readonly Route[] => [
  { kind: "workspace", workspaceId },
  { kind: "new-loose", workspaceId },
  { kind: "goals", workspaceId },
  { kind: "inbox", workspaceId },
  ...data.projects.map(({ id }): Route => ({
    kind: "project",
    projectId: id,
    view: "home",
    workspaceId,
  })),
  ...[data.assistant, ...(data.agents ?? [])].flatMap((agent) =>
    agent === undefined
      ? []
      : [{ agentId: agent.id, kind: "agent", workspaceId } satisfies Route],
  ),
];

/** The ids of every Session list the shell's data holds and every right panel shows. */
const sessionListsOf = (data: PreviewData) => [
  ...data.projects.map(({ sessions }) => sessions),
  data.looseSessions ?? [],
  ...Object.values(data.agentSessions ?? {}),
  ...panelRoutesOf(data).map((route) => panelOf(data, route).sessions),
];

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
