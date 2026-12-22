import { describe, expect, it } from "vitest";

import {
  type AgentRow,
  type PreviewData,
  type SessionRow,
  waitingOf,
  waitsOnYou,
} from "../..";

import {
  agentsOf,
  centreChatOf,
  conversationDataOf,
  dockProjectIdOf,
  draftRouteOf,
  hasProjectPanel,
  NO_PROJECT_ID,
  panelOf,
  pathOf,
  projectPanelHrefOf,
  projectViewOf,
  railRouteOf,
  railTargetOf,
  type Route,
  routeOfSegments,
  sessionRouteOf,
  shownSessionIdOf,
} from "./routes";

const session = (id: string, title = id): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status: "idle",
  statusLine: "",
  title,
  when: "1m ago",
});

const agent = (id: string, homeSessionId?: string): AgentRow => ({
  avatar: { initial: id.slice(0, 1).toUpperCase(), tone: 2 },
  ...(homeSessionId === undefined ? {} : { homeSessionId }),
  id,
  name: `Agent ${id}`,
  scope: { kind: "workspace", projectIds: [] },
});

const DATA: PreviewData = {
  agents: [agent("scout", "scout-home"), agent("quiet")],
  agentSessions: { scout: [session("scout-child", "Look for regressions")] },
  assistant: agent("assistant", "assistant-home"),
  conversations: {},
  looseSessions: [session("trip", "Plan the trip")],
  picker: { effort: "High", model: "Model" },
  projects: [
    {
      avatar: { initial: "P", tone: 1 },
      id: "pantry",
      name: "Pantry",
      sessions: [session("sync", "Fix the sync retry")],
      unread: 0,
    },
    {
      avatar: { initial: "L", tone: 3 },
      id: "ledger",
      name: "Ledger",
      sessions: [session("export")],
      unread: 0,
    },
  ],
  routines: [
    {
      agentId: "scout",
      id: "nightly",
      name: "Nightly sweep",
      projectId: "ledger",
      schedule: { kind: "cron", summary: "Daily 02:00" },
      state: "active",
    },
  ],
  usage: [],
};

const W = { workspaceId: "home" } as const;

const ROUTES: readonly (readonly [string, Route])[] = [
  ["/preview/settings", { kind: "settings" }],
  ["/preview/w/home", { ...W, kind: "workspace" }],
  ["/preview/w/home/new", { ...W, kind: "new" }],
  ["/preview/w/home/tasks", { ...W, kind: "goals" }],
  ["/preview/w/home/tasks/g1", { ...W, goalId: "g1", kind: "goal" }],
  ["/preview/w/home/agents", { ...W, kind: "agents" }],
  ["/preview/w/home/agents/scout", { ...W, agentId: "scout", kind: "agent" }],
  [
    "/preview/w/home/agents/scout/s/scout-child",
    { ...W, agentId: "scout", kind: "agent", sessionId: "scout-child" },
  ],
  ["/preview/w/home/routines", { ...W, kind: "routines" }],
  ["/preview/w/home/inbox", { ...W, kind: "inbox" }],
  ["/preview/w/home/s/new", { ...W, kind: "new-loose" }],
  [
    "/preview/w/home/s/trip",
    { ...W, kind: "loose-session", sessionId: "trip" },
  ],
  ["/preview/w/home/routines/r1", { ...W, kind: "routine", routineId: "r1" }],
  [
    "/preview/w/home/p/pantry",
    { ...W, kind: "project", projectId: "pantry", view: "home" },
  ],
  [
    "/preview/w/home/p/pantry/s/new",
    { ...W, kind: "new-session", projectId: "pantry" },
  ],
  [
    "/preview/w/home/p/pantry/s/sync",
    { ...W, kind: "session", projectId: "pantry", sessionId: "sync" },
  ],
  [
    "/preview/w/home/p/pantry/routines/r1",
    { ...W, kind: "project-routine", projectId: "pantry", routineId: "r1" },
  ],
];

const segmentsOf = (path: string) => path.split("/").slice(2);

describe("routeOfSegments and pathOf", () => {
  it.each(ROUTES)("reads %s", (path, route) => {
    expect(routeOfSegments(segmentsOf(path))).toEqual(route);
  });

  it.each(ROUTES)("writes the path of %s", (path, route) => {
    expect(pathOf(route)).toBe(path);
  });

  it("reads the Tasks page's old /goals address as the Tasks page", () => {
    expect(routeOfSegments(segmentsOf("/preview/w/home/goals"))).toEqual({
      ...W,
      kind: "goals",
    });
    expect(routeOfSegments(segmentsOf("/preview/w/home/goals/g1"))).toEqual({
      ...W,
      goalId: "g1",
      kind: "goal",
    });
  });

  it("reads a Project's Routines address as its Home, where its Routines live", () => {
    expect(
      routeOfSegments(segmentsOf("/preview/w/home/p/pantry/routines")),
    ).toEqual({ ...W, kind: "project", projectId: "pantry", view: "home" });
  });

  it("writes a Project's Settings tab as a search param", () => {
    expect(
      pathOf({ ...W, kind: "project", projectId: "pantry", view: "settings" }),
    ).toBe("/preview/w/home/p/pantry?panel=settings");
  });

  it("writes a Project's GitHub tab as a search param and reads it back", () => {
    const path = pathOf({
      ...W,
      kind: "project",
      projectId: "pantry",
      view: "github",
    });
    expect(path).toBe("/preview/w/home/p/pantry?panel=github");
  });

  it("reads a settings sub-page as settings with its section, and writes it back", () => {
    const route = routeOfSegments(["settings", "account"]);
    expect(route).toEqual({ kind: "settings", section: "account" });
    expect(route === undefined ? undefined : pathOf(route)).toBe(
      "/preview/settings/account",
    );
  });

  it.each([
    [[]],
    [["w"]],
    [["x", "home"]],
    [["w", "home", "p"]],
    [["w", "home", "p", "pantry", "nope"]],
    [["w", "home", "p", "pantry", "settings"]],
    [["w", "home", "p", "pantry", "s"]],
    [["w", "home", "unknown"]],
  ])("names no page for %j", (segments) => {
    expect(routeOfSegments(segments)).toBeUndefined();
  });

  it("decodes and encodes ids", () => {
    const route = {
      ...W,
      kind: "project",
      projectId: "a b/c",
      view: "home",
    } as const;
    expect(pathOf(route)).toBe("/preview/w/home/p/a%20b%2Fc");
    expect(routeOfSegments(["w", "home", "p", "a%20b%2Fc"])).toEqual(route);
    expect(routeOfSegments(["w", "home", "p", "%E0%A4%A"])).toMatchObject({
      projectId: "%E0%A4%A",
    });
  });
});

describe("hasProjectPanel", () => {
  it("shows the right panel on Project, Session and Agent chat pages", () => {
    [
      "w/ws/p/pantry",
      "w/ws/p/pantry/s/one",
      "w/ws/p/pantry/s/new",
      "w/ws/s/one",
      "w/ws/s/new",
      "w/ws/agents/scout",
    ].forEach((path) => {
      expect([path, hasProjectPanel(routeOfSegments(path.split("/")))]).toEqual(
        [path, true],
      );
    });
  });

  it("hides it on the pages with no Project, so their views get the width", () => {
    [
      "w/ws",
      "w/ws/inbox",
      "w/ws/tasks",
      "w/ws/tasks/g1",
      "w/ws/goals",
      "w/ws/agents",
      "w/ws/routines",
      "w/ws/routines/r1",
      "w/ws/p/pantry/routines/r1",
      "w/ws/new",
      "settings",
    ].forEach((path) => {
      expect([path, hasProjectPanel(routeOfSegments(path.split("/")))]).toEqual(
        [path, false],
      );
    });
    expect(hasProjectPanel()).toBe(false);
  });
});

describe("railTargetOf", () => {
  it.each([
    [{ ...W, agentId: "assistant", kind: "agent" }, { kind: "assistant" }],
    [
      { ...W, agentId: "scout", kind: "agent" },
      { agentId: "scout", kind: "agent" },
    ],
    [{ ...W, kind: "inbox" }, { kind: "inbox" }],
    [{ ...W, kind: "agents" }, { kind: "agents" }],
    [{ ...W, goalId: "g", kind: "goal" }, { kind: "goals" }],
    [{ ...W, kind: "routine", routineId: "r" }, { kind: "routines" }],
    [{ kind: "settings" }, { kind: "settings" }],
    [
      { ...W, kind: "session", projectId: "pantry", sessionId: "s" },
      { kind: "project", projectId: "pantry", sessionId: "s" },
    ],
    [
      { ...W, kind: "new-session", projectId: "pantry" },
      { kind: "project", projectId: "pantry" },
    ],
    [
      { ...W, kind: "project-routine", projectId: "pantry", routineId: "r" },
      { kind: "project", projectId: "pantry" },
    ],
    [{ ...W, kind: "workspace" }, { kind: "assistant" }],
    [{ ...W, kind: "new-loose" }, undefined],
    [{ ...W, kind: "loose-session", sessionId: "trip" }, undefined],
    [{ ...W, kind: "new" }, undefined],
  ] as const)("highlights the row of %j", (route, target) => {
    expect(railTargetOf(route, "assistant")).toEqual(target);
  });
});

describe("railRouteOf", () => {
  it("leads each rail row to its page", () => {
    expect(
      pathOf(railRouteOf("home", { kind: "assistant" }, "assistant")),
    ).toBe("/preview/w/home/agents/assistant");
    expect(pathOf(railRouteOf("home", { kind: "assistant" }))).toBe(
      "/preview/w/home/agents",
    );
    expect(pathOf(railRouteOf("home", { kind: "goals" }))).toBe(
      "/preview/w/home/tasks",
    );
    expect(pathOf(railRouteOf("home", { kind: "routines" }))).toBe(
      "/preview/w/home/routines",
    );
    expect(pathOf(railRouteOf("home", { kind: "inbox" }))).toBe(
      "/preview/w/home/inbox",
    );
    expect(
      pathOf(railRouteOf("home", { agentId: "scout", kind: "agent" })),
    ).toBe("/preview/w/home/agents/scout");
    expect(
      pathOf(railRouteOf("home", { kind: "project", projectId: "ledger" })),
    ).toBe("/preview/w/home/p/ledger");
    expect(
      pathOf(
        railRouteOf("home", {
          kind: "project",
          projectId: "ledger",
          sessionId: "s1",
        }),
      ),
    ).toBe("/preview/w/home/p/ledger/s/s1");
    expect(pathOf(railRouteOf("home", { kind: "settings" }))).toBe(
      "/preview/settings",
    );
    expect(
      pathOf(railRouteOf("home", { kind: "workspace", workspaceId: "studio" })),
    ).toBe("/preview/w/studio");
  });
});

describe("shownSessionIdOf and projectPanelHrefOf", () => {
  it("names the Session a Project's, a loose or an Agent's page shows, and none elsewhere", () => {
    expect(
      shownSessionIdOf({
        ...W,
        kind: "session",
        projectId: "p",
        sessionId: "a",
      }),
    ).toBe("a");
    expect(
      shownSessionIdOf({ ...W, kind: "loose-session", sessionId: "b" }),
    ).toBe("b");
    expect(
      shownSessionIdOf({ ...W, agentId: "x", kind: "agent", sessionId: "c" }),
    ).toBe("c");
    expect(shownSessionIdOf({ ...W, agentId: "x", kind: "agent" })).toBe(
      undefined,
    );
    expect(
      shownSessionIdOf({ ...W, kind: "project", projectId: "p", view: "home" }),
    ).toBe(undefined);
  });

  it("names every panel tab in the address, Home too", () => {
    expect(projectPanelHrefOf("home", "ledger", "home")).toBe(
      "/preview/w/home/p/ledger?panel=home",
    );
    expect(projectPanelHrefOf("home", "ledger", "github")).toBe(
      "/preview/w/home/p/ledger?panel=github",
    );
  });
});

describe("agentsOf", () => {
  it("puts the Assistant first", () => {
    expect(agentsOf(DATA).map(({ id }) => id)).toEqual([
      "assistant",
      "scout",
      "quiet",
    ]);
  });
});

describe("panelOf", () => {
  it("lists a Project's Sessions on its pages and marks the open one", () => {
    expect(
      panelOf(DATA, {
        ...W,
        kind: "project",
        projectId: "pantry",
        view: "settings",
      }),
    ).toEqual({
      sessions: [session("sync", "Fix the sync retry")],
    });
    expect(
      panelOf(DATA, {
        ...W,
        kind: "session",
        projectId: "pantry",
        sessionId: "sync",
      }).selectedSessionId,
    ).toBe("sync");
  });

  it("lists the Sessions an Agent started and its Routines", () => {
    const panel = panelOf(DATA, {
      ...W,
      agentId: "scout",
      kind: "agent",
      sessionId: "scout-child",
    });
    expect(panel.sessions.map(({ id }) => id)).toEqual(["scout-child"]);
    expect(panel.selectedSessionId).toBe("scout-child");
  });

  it("lists nothing for an Agent that started nothing", () => {
    expect(panelOf(DATA, { ...W, agentId: "quiet", kind: "agent" })).toEqual({
      sessions: [],
    });
  });

  it("lists every Session on the Workspace's other pages, no Project first", () => {
    expect(
      panelOf(DATA, { ...W, kind: "goals" }).sessions.map(({ id }) => id),
    ).toEqual(["trip", "sync", "export"]);
    expect(panelOf(DATA).sessions).toHaveLength(3);
  });
});

describe("sessionRouteOf", () => {
  it("opens a Session under the open Agent", () => {
    expect(
      sessionRouteOf(DATA, { ...W, agentId: "scout", kind: "agent" }, "x"),
    ).toEqual({
      ...W,
      agentId: "scout",
      kind: "agent",
      sessionId: "x",
    });
  });

  it("opens a Session under its own Project", () => {
    expect(sessionRouteOf(DATA, { ...W, kind: "goals" }, "export")).toEqual({
      ...W,
      kind: "session",
      projectId: "ledger",
      sessionId: "export",
    });
  });

  it("opens nothing for an unknown Session or outside a Workspace", () => {
    expect(
      sessionRouteOf(DATA, { ...W, kind: "goals" }, "gone"),
    ).toBeUndefined();
    expect(sessionRouteOf(DATA, { kind: "settings" }, "sync")).toBeUndefined();
    expect(sessionRouteOf(DATA, undefined, "sync")).toBeUndefined();
  });
});

describe("centreChatOf", () => {
  const PANTRY = { ...W, kind: "project", projectId: "pantry" } as const;

  it("shows a Project's chat whichever panel tab is open", () => {
    expect(centreChatOf(DATA, { ...PANTRY, view: "settings" })).toEqual({
      show: { kind: "project", projectId: "pantry" },
    });
  });

  it("shows a Session full page with a way back to its Project's chat", () => {
    expect(
      centreChatOf(DATA, {
        ...W,
        kind: "session",
        projectId: "pantry",
        sessionId: "sync",
      }),
    ).toEqual({
      back: { label: "Pantry", route: { ...PANTRY, view: "home" } },
      show: { kind: "session", sessionId: "sync" },
    });
  });

  it("shows a New Session and an Agent's chat", () => {
    expect(
      centreChatOf(DATA, { ...W, kind: "new-session", projectId: "ledger" }),
    ).toEqual({ show: { kind: "new", projectId: "ledger" } });
    expect(
      centreChatOf(DATA, { ...W, agentId: "quiet", kind: "agent" }),
    ).toEqual({ show: { agentId: "quiet", kind: "agent" } });
  });

  it("shows a Session an Agent started with a way back to its chat", () => {
    expect(
      centreChatOf(DATA, {
        ...W,
        agentId: "scout",
        kind: "agent",
        sessionId: "scout-child",
      })?.back,
    ).toEqual({
      label: "Agent scout",
      route: { ...W, agentId: "scout", kind: "agent" },
    });
  });

  it("falls back to the id for an unknown owner's back link", () => {
    expect(
      centreChatOf(DATA, {
        ...W,
        kind: "session",
        projectId: "gone",
        sessionId: "x",
      })?.back?.label,
    ).toBe("gone");
  });

  it("shows no conversation on other pages", () => {
    expect(centreChatOf(DATA, { ...W, kind: "goals" })).toBeUndefined();
    expect(centreChatOf(DATA, { kind: "settings" })).toBeUndefined();
  });
});

describe("the Sessions in no Project", () => {
  it("lists them on the Workspace's home and marks the open one", () => {
    expect(panelOf(DATA, { ...W, kind: "workspace" }).sessions).toEqual([
      session("trip", "Plan the trip"),
    ]);
    expect(
      panelOf(DATA, { ...W, kind: "loose-session", sessionId: "trip" })
        .selectedSessionId,
    ).toBe("trip");
  });

  it("lists a Project's Sessions beside one of them opened at the Workspace's level, so the panel counts what the rail counts", () => {
    const stuck: SessionRow = { ...session("stuck"), status: "failed" };
    const data: PreviewData = {
      ...DATA,
      projects: DATA.projects.map((project, index) =>
        index === 0
          ? { ...project, sessions: [stuck, ...project.sessions] }
          : project,
      ),
    };
    expect(waitingOf(data)).toHaveLength(1);
    // A Project's Session opened at the Workspace's level (the F4.22 capture).
    const panel = panelOf(data, {
      ...W,
      kind: "loose-session",
      sessionId: "sync",
    });
    expect(panel.selectedSessionId).toBe("sync");
    expect(panel.sessions.map(({ id }) => id)).toEqual(["stuck", "sync"]);
    expect(panel.sessions.filter(waitsOnYou)).toHaveLength(1);
  });

  it("never repeats Home's list on Home or a new Session: only the ones in no Project", () => {
    const routes: readonly Route[] = [
      { ...W, kind: "workspace" },
      { ...W, kind: "new-loose" },
    ];
    expect(
      routes.map((route) => panelOf(DATA, route).sessions.map(({ id }) => id)),
    ).toEqual([["trip"], ["trip"]]);
  });

  it("opens one on its own page with a way back home", () => {
    const route = sessionRouteOf(DATA, { ...W, kind: "workspace" }, "trip");
    expect(route).toEqual({ ...W, kind: "loose-session", sessionId: "trip" });
    expect(route === undefined ? undefined : centreChatOf(DATA, route)).toEqual(
      {
        back: { label: "Home", route: { ...W, kind: "workspace" } },
        show: { kind: "session", sessionId: "trip" },
      },
    );
  });

  it("lets the conversation view find them under No Project", () => {
    const seen = conversationDataOf(DATA).projects.at(-1);
    expect(seen).toMatchObject({ id: NO_PROJECT_ID, name: "No Project" });
    expect(seen?.sessions).toBe(DATA.looseSessions);
    const { looseSessions: _none, ...bare } = DATA;
    expect(conversationDataOf(bare)).toBe(bare);
  });

  it("shows the Assistant's chat on the home and an empty new Session", () => {
    expect(centreChatOf(DATA, { ...W, kind: "workspace" })?.show).toEqual({
      agentId: "assistant",
      kind: "agent",
    });
    expect(centreChatOf(DATA, { ...W, kind: "new-loose" })?.show).toEqual({
      kind: "new",
      projectId: NO_PROJECT_ID,
    });
  });
});

const dated = (id: string, updatedAt: string): SessionRow => ({
  ...session(id),
  updatedAt,
});

describe("draftRouteOf", () => {
  const { looseSessions: _none, ...live } = DATA;

  it("drafts a Workspace's New Session in the Project used last while the data holds no Session outside a Project", () => {
    const data: PreviewData = {
      ...live,
      projects: live.projects.map((project) => ({
        ...project,
        sessions: [
          dated(
            `${project.id}-one`,
            project.id === "ledger"
              ? "2026-11-26T10:00:00Z"
              : "2026-11-25T10:00:00Z",
          ),
        ],
      })),
    };
    expect(draftRouteOf(data, { ...W, kind: "new-loose" })).toEqual({
      ...W,
      kind: "new-session",
      projectId: "ledger",
    });
  });

  it("takes the first Project when no Session is dated, and keeps every other route", () => {
    expect(draftRouteOf(live, { ...W, kind: "new-loose" })).toEqual({
      ...W,
      kind: "new-session",
      projectId: "pantry",
    });
    const project: Route = {
      ...W,
      kind: "project",
      projectId: "pantry",
      view: "home",
    };
    expect(draftRouteOf(live, project)).toBe(project);
  });

  it("keeps the Project-less draft where the data holds such Sessions, and where the Workspace has no Project", () => {
    const loose: Route = { ...W, kind: "new-loose" };
    expect(draftRouteOf(DATA, loose)).toBe(loose);
    expect(draftRouteOf({ ...live, projects: [] }, loose)).toBe(loose);
  });
});

describe("projectViewOf", () => {
  it("reads the panel tab, Home by default", () => {
    expect(projectViewOf("settings")).toBe("settings");
    expect(projectViewOf("github")).toBe("github");
    expect(projectViewOf("agents")).toBe("home");
    expect(projectViewOf()).toBe("home");
  });
});

describe("dockProjectIdOf", () => {
  const scoped: PreviewData = {
    ...DATA,
    agents: [
      { ...agent("scout"), scope: { kind: "project", projectId: "ledger" } },
      agent("quiet"),
    ],
  };

  it("takes the Project of an Agent of one Project, so its dock lists that Project's Agents", () => {
    expect(
      dockProjectIdOf(scoped, { ...W, agentId: "scout", kind: "agent" }),
    ).toBe("ledger");
  });

  it("takes the route's own Project, and none for a Workspace Agent", () => {
    expect(
      dockProjectIdOf(scoped, {
        ...W,
        kind: "project",
        projectId: "pantry",
        view: "settings",
      }),
    ).toBe("pantry");
    expect(
      dockProjectIdOf(scoped, { ...W, agentId: "quiet", kind: "agent" }),
    ).toBeUndefined();
    expect(
      dockProjectIdOf(scoped, { ...W, kind: "workspace" }),
    ).toBeUndefined();
  });
});
