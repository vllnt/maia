import assert from "node:assert/strict";
import test from "node:test";

import {
  type AttentionReason,
  emptyPortfolioIndex,
  type IndexedProject,
  type IndexedWorkspace,
  type PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import type { NodeEntry } from "@maiaos/client-core/node-registry";

import {
  emptyCue,
  expandedWith,
  projectSidebarTree,
  SIDEBAR_SESSION_CAP,
  SIDEBAR_WORKSPACE_CAP,
  type SidebarEntry,
  sidebarId,
  type SidebarNode,
  sidebarRoute,
  sidebarSelection,
  type SidebarSession,
  type SidebarTarget,
  sidebarTargetOf,
  type SidebarView,
} from "./tree.ts";

const at = (minute: number) =>
  `2026-10-02T10:${String(minute).padStart(2, "0")}:00.000Z`;

const EXECUTORS: ReadonlyMap<string, string> = new Map([
  ["claude-code", "Claude Code"],
  ["codex-cli", "Codex"],
]);

const view = (target?: SidebarTarget): SidebarView => ({
  executorName: (kind) =>
    kind === undefined ? "Session" : (EXECUTORS.get(kind) ?? kind),
  ...(target === undefined ? {} : { target }),
});

const build = (index: PortfolioIndex, target?: SidebarTarget) =>
  projectSidebarTree(index, view(target));

const session = (
  id: string,
  projectId: string,
  extra: Partial<SidebarSession> = {},
): SidebarSession => ({
  createdAt: "2026-10-02T09:00:00.000Z",
  id,
  projectId,
  revision: "2",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at(0),
  workspaceId: "workspace_one",
  workspaceRevision: "1",
  ...extra,
});

const project = (id: string, name: string): IndexedProject => ({
  id,
  name,
  revision: "1",
  workspaceIds: ["workspace_one"],
});

const workspace = (
  id: string,
  name: string,
  projectIds: readonly string[],
): IndexedWorkspace => ({ id, name, projectIds, revision: "1" });

const indexOf = ({
  attention = [],
  projects,
  sessions = [],
  workspaces,
}: {
  attention?: readonly (readonly [string, AttentionReason])[];
  projects: readonly IndexedProject[];
  sessions?: readonly SidebarSession[];
  workspaces: readonly IndexedWorkspace[];
}): PortfolioIndex => ({
  ...emptyPortfolioIndex("local"),
  attention: new Map(attention),
  projects: new Map(projects.map((value) => [value.id, value])),
  sessions: new Map(sessions.map((value) => [value.id, value])),
  workspaces: new Map(workspaces.map((value) => [value.id, value])),
});

/** `count` Sessions of one Project; a higher number changed later. */
const many = (
  count: number,
  projectId = "project_api",
  prefix = "session",
): SidebarSession[] =>
  Array.from({ length: count }, (_, position) =>
    session(`${prefix}_${String(position).padStart(2, "0")}`, projectId, {
      updatedAt: at(position),
    }),
  );

/** Every row's label, two spaces deeper per level. */
const outline = (
  nodes: readonly SidebarNode[] | undefined,
  depth = 0,
): string[] =>
  (nodes ?? []).flatMap((node) => [
    `${"  ".repeat(depth)}${node.label}`,
    ...outline(node.nodes, depth + 1),
  ]);

const rowsOf = (nodes: readonly SidebarNode[] | undefined): SidebarNode[] =>
  (nodes ?? []).flatMap((node) => [node, ...rowsOf(node.nodes)]);

const onePerRow = (tree: ReturnType<typeof build>) => {
  const ids = rowsOf(tree.nodes).map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(new Set(ids), new Set(tree.entries.keys()));
};

void test("Workspaces and Projects follow their names and Sessions their latest change", () => {
  const tree = build(
    indexOf({
      projects: [
        project("project_b", "Beta"),
        project("project_a", "alpha"),
        project("project_g2", "Gamma"),
        project("project_g1", "Gamma"),
        project("project_z", "Zed"),
      ],
      sessions: [
        session("session_old", "project_a", {
          title: "Old",
          updatedAt: at(1),
        }),
        session("session_new", "project_a", {
          title: "New",
          updatedAt: at(30),
        }),
        session("session_tie_b", "project_a", {
          title: "Tie B",
          updatedAt: at(15),
        }),
        session("session_tie_a", "project_a", {
          title: "Tie A",
          updatedAt: at(15),
        }),
      ],
      workspaces: [
        workspace("workspace_2", "Zulu", ["project_z"]),
        workspace("workspace_1", "Acme", [
          "project_b",
          "project_g2",
          "project_a",
          "project_g1",
        ]),
      ],
    }),
  );
  assert.deepEqual(outline(tree.nodes), [
    "Acme",
    "  alpha",
    "    New",
    "    Tie A",
    "    Tie B",
    "    Old",
    "  Beta",
    "  Gamma",
    "  Gamma",
    "Zulu",
    "  Zed",
  ]);
  assert.deepEqual(
    tree.nodes[0]?.nodes?.slice(2).map(({ id }) => id),
    [sidebarId("project", "project_g1"), sidebarId("project", "project_g2")],
  );
  assert.equal(tree.note, undefined);
  onePerRow(tree);
});

void test("a Session without a title is named by its executor and the end of its ID", () => {
  const tree = build(
    indexOf({
      projects: [project("project_api", "API")],
      sessions: [
        session("session_abcd1234", "project_api", {
          executor: { connectionId: "connection_one", kind: "claude-code" },
          updatedAt: at(3),
        }),
        session("session_efgh5678", "project_api", {
          executor: { connectionId: "connection_one", kind: "codex-cli" },
          updatedAt: at(2),
        }),
        session("session_ijkl9012", "project_api", { updatedAt: at(1) }),
      ],
      workspaces: [workspace("workspace_one", "One", ["project_api"])],
    }),
  );
  assert.deepEqual(outline(tree.nodes), [
    "One",
    "  API",
    "    Claude Code …1234",
    "    Codex …5678",
    "    Session …9012",
  ]);
});

void test("a Project lists its newest Sessions up to the cap and a N more Sessions row opens it", () => {
  const tree = build(
    indexOf({
      projects: [
        project("project_api", "API"),
        project("project_docs", "Docs"),
      ],
      sessions: [
        ...many(SIDEBAR_SESSION_CAP + 3),
        ...many(SIDEBAR_SESSION_CAP, "project_docs", "docs"),
      ],
      workspaces: [
        workspace("workspace_one", "One", ["project_api", "project_docs"]),
      ],
    }),
  );
  const [api, documentation] = tree.nodes[0]?.nodes ?? [];
  assert.deepEqual(
    api?.nodes?.map(({ id }) => id),
    [
      ...Array.from({ length: SIDEBAR_SESSION_CAP }, (_, position) =>
        sidebarId(
          "session",
          `session_${String(SIDEBAR_SESSION_CAP + 2 - position).padStart(2, "0")}`,
        ),
      ),
      sidebarId("more", "project_api"),
    ],
  );
  assert.equal(api?.nodes?.at(-1)?.label, "3 more Sessions");
  assert.deepEqual(tree.entries.get(sidebarId("more", "project_api")), {
    kind: "more",
    targetId: "project_api",
  });
  assert.equal(documentation?.nodes?.length, SIDEBAR_SESSION_CAP);
  assert.ok(
    documentation?.nodes?.every(
      (row) => tree.entries.get(row.id)?.kind === "session",
    ),
  );
  onePerRow(tree);
});

void test("attention rolls up from every Session to its Project and Workspace, shown or not", () => {
  const { entries } = build(
    indexOf({
      attention: [
        ["session_00", "failed"],
        ["session_10", "approval_pending"],
        ["session_other", "question"],
      ],
      projects: [
        project("project_api", "API"),
        project("project_docs", "Docs"),
      ],
      sessions: [
        ...many(SIDEBAR_SESSION_CAP + 3),
        session("session_other", "project_docs"),
      ],
      workspaces: [
        workspace("workspace_one", "One", ["project_api", "project_docs"]),
        workspace("workspace_two", "Two", []),
      ],
    }),
  );
  const entry = (kind: "project" | "session" | "workspace", id: string) =>
    entries.get(sidebarId(kind, id));
  assert.equal(entry("session", "session_10")?.attention, "approval_pending");
  assert.equal(entry("session", "session_09")?.attention, undefined);
  assert.equal(entry("project", "project_api")?.attentionCount, 2);
  assert.equal(entry("project", "project_docs")?.attentionCount, 1);
  assert.equal(entry("workspace", "workspace_one")?.attentionCount, 3);
  assert.equal(entry("workspace", "workspace_two")?.attentionCount, undefined);
});

void test("an empty Node has no rows and no note", () => {
  const tree = build(emptyPortfolioIndex("local"));
  assert.deepEqual(tree.nodes, []);
  assert.equal(tree.entries.size, 0);
  assert.equal(tree.note, undefined);
});

void test("a Workspace without Projects and a Project without Sessions are leaves", () => {
  const tree = build(
    indexOf({
      projects: [project("project_api", "API")],
      workspaces: [
        workspace("workspace_one", "One", ["project_api"]),
        workspace("workspace_two", "Two", []),
      ],
    }),
  );
  assert.deepEqual(outline(tree.nodes), ["One", "  API", "Two"]);
  assert.equal(tree.nodes[0]?.nodes?.[0]?.nodes, undefined);
  assert.equal(tree.nodes[1]?.nodes, undefined);
});

void test("a Project two Workspaces list shows under the first by name, so each row ID is unique", () => {
  const tree = build(
    indexOf({
      projects: [project("project_api", "API")],
      workspaces: [
        workspace("workspace_b", "B", ["project_api"]),
        workspace("workspace_a", "A", ["project_api"]),
      ],
    }),
  );
  assert.deepEqual(outline(tree.nodes), ["A", "  API", "B"]);
  onePerRow(tree);
});

const here: NodeEntry = {
  hostLabel: "This computer",
  kind: "local",
  nodeId: "local",
};

const remote: NodeEntry = {
  hostLabel: "vps",
  kind: "remote",
  nodeId: "remote:vps",
};

/** Two Nodes side by side, as the combined view holds them. */
const twoNodes = (shared: boolean): PortfolioIndex => ({
  ...indexOf({
    projects: [
      project("project_here", "Here"),
      project("project_there", "There"),
    ],
    sessions: [
      session("session_here", "project_here", { title: "Here" }),
      session("session_there", "project_there", { title: "There" }),
    ],
    workspaces: [
      workspace("workspace_here", "Mine", ["project_here"]),
      workspace("workspace_there", "Theirs", ["project_there"]),
    ],
  }),
  nodeId: "all",
  projectNodes: new Map([
    ["project_here", here],
    ["project_there", remote],
  ]),
  sessionNodes: new Map([
    ["session_here", here],
    ["session_there", remote],
  ]),
  shared: {
    projects: new Set(shared ? ["project_there"] : []),
    sessions: new Set(shared ? ["session_there"] : []),
  },
});

void test("a view over more than one Node names each Project's Node", () => {
  const tree = build(twoNodes(false));
  assert.deepEqual(outline(tree.nodes), [
    "Mine",
    "  Here",
    "    Here",
    "Theirs",
    "  There",
    "    There",
  ]);
  const nodeName = (kind: SidebarEntry["kind"], id: string) =>
    tree.entries.get(sidebarId(kind, id))?.nodeName;
  assert.equal(nodeName("project", "project_here"), "This computer");
  assert.equal(nodeName("project", "project_there"), "vps");
  assert.equal(nodeName("workspace", "workspace_there"), undefined);
  assert.equal(tree.note, undefined);
  assert.ok(rowsOf(tree.nodes).every((row) => row.disabled === undefined));
  onePerRow(tree);
});

void test("a Project or Session more than one Node holds is disabled, a Workspace is not", () => {
  const tree = build(twoNodes(true));
  const disabled = (kind: SidebarEntry["kind"], id: string) =>
    rowsOf(tree.nodes).find((row) => row.id === sidebarId(kind, id))?.disabled;
  assert.equal(disabled("project", "project_there"), true);
  assert.equal(disabled("session", "session_there"), true);
  assert.equal(disabled("workspace", "workspace_there"), undefined);
  assert.equal(disabled("project", "project_here"), undefined);
  assert.equal(disabled("session", "session_here"), undefined);
  assert.equal(tree.note, undefined);
});

void test("a shared Project disables its N more Sessions row too", () => {
  const tree = build({
    ...indexOf({
      projects: [project("project_api", "API")],
      sessions: many(SIDEBAR_SESSION_CAP + 1),
      workspaces: [workspace("workspace_one", "One", ["project_api"])],
    }),
    shared: { projects: new Set(["project_api"]), sessions: new Set() },
  });
  const shared = tree.nodes[0]?.nodes?.[0];
  assert.equal(shared?.disabled, true);
  assert.equal(shared?.nodes?.at(-1)?.label, "1 more Session");
  assert.equal(shared?.nodes?.at(-1)?.disabled, true);
  assert.equal(shared?.nodes?.[0]?.disabled, undefined);
});

void test("a route selects its row and opens the rows above it, and the row itself when it holds rows", () => {
  const tree = build(
    indexOf({
      projects: [project("project_api", "API")],
      sessions: many(SIDEBAR_SESSION_CAP + 2),
      workspaces: [workspace("workspace_one", "One", ["project_api"])],
    }),
  );
  assert.deepEqual(
    sidebarSelection(tree, { id: "session_09", kind: "session" }),
    {
      expandedIds: [
        sidebarId("workspace", "workspace_one"),
        sidebarId("project", "project_api"),
      ],
      selectedId: sidebarId("session", "session_09"),
    },
  );
  assert.deepEqual(
    sidebarSelection(tree, { id: "project_api", kind: "project" }),
    {
      expandedIds: [
        sidebarId("workspace", "workspace_one"),
        sidebarId("project", "project_api"),
      ],
      selectedId: sidebarId("project", "project_api"),
    },
  );
  assert.deepEqual(
    sidebarSelection(tree, { id: "workspace_one", kind: "workspace" }),
    {
      expandedIds: [sidebarId("workspace", "workspace_one")],
      selectedId: sidebarId("workspace", "workspace_one"),
    },
  );
});

void test("a route the tree does not list opens and selects nothing", () => {
  const tree = build(emptyPortfolioIndex("local"));
  assert.deepEqual(
    sidebarSelection(tree, { id: "session_missing", kind: "session" }),
    { expandedIds: [] },
  );
});

void test("the open Session shows after the newest ones when it ranks past the cap", () => {
  const index = indexOf({
    projects: [project("project_api", "API")],
    sessions: many(SIDEBAR_SESSION_CAP + 3),
    workspaces: [workspace("workspace_one", "One", ["project_api"])],
  });
  const target: SidebarTarget = { id: "session_00", kind: "session" };
  const tree = build(index, target);
  const [api] = tree.nodes[0]?.nodes ?? [];
  assert.equal(api?.nodes?.length, SIDEBAR_SESSION_CAP + 2);
  assert.equal(
    api?.nodes?.[SIDEBAR_SESSION_CAP]?.id,
    sidebarId("session", "session_00"),
  );
  assert.equal(api?.nodes?.at(-1)?.label, "2 more Sessions");
  assert.deepEqual(sidebarSelection(tree, target), {
    expandedIds: [
      sidebarId("workspace", "workspace_one"),
      sidebarId("project", "project_api"),
    ],
    selectedId: sidebarId("session", "session_00"),
  });
  onePerRow(tree);
  const newest = build(index, { id: "session_10", kind: "session" });
  assert.equal(
    newest.nodes[0]?.nodes?.[0]?.nodes?.length,
    SIDEBAR_SESSION_CAP + 1,
  );
  assert.equal(
    newest.nodes[0]?.nodes?.[0]?.nodes?.at(-1)?.label,
    "3 more Sessions",
  );
});

void test("the last Session past the cap leaves no N more Sessions row", () => {
  const tree = build(
    indexOf({
      projects: [project("project_api", "API")],
      sessions: many(SIDEBAR_SESSION_CAP + 1),
      workspaces: [workspace("workspace_one", "One", ["project_api"])],
    }),
    { id: "session_00", kind: "session" },
  );
  const rows = tree.nodes[0]?.nodes?.[0]?.nodes ?? [];
  assert.equal(rows.length, SIDEBAR_SESSION_CAP + 1);
  assert.ok(rows.every((row) => !row.label.includes("more")));
});

const entry = (kind: SidebarEntry["kind"]): SidebarEntry => ({
  kind,
  targetId: "id_one",
});

void test("a row opens its page, and a URL maps back to its row", () => {
  assert.deepEqual(sidebarRoute(entry("workspace")), {
    name: "workspace",
    workspaceId: "id_one",
  });
  assert.deepEqual(sidebarRoute(entry("project")), {
    name: "project",
    projectId: "id_one",
  });
  assert.deepEqual(sidebarRoute(entry("more")), {
    name: "project",
    projectId: "id_one",
  });
  assert.deepEqual(sidebarRoute(entry("session")), {
    name: "session",
    sessionId: "id_one",
  });
  assert.deepEqual(sidebarTargetOf("s", "s_1"), { id: "s_1", kind: "session" });
  assert.deepEqual(sidebarTargetOf("p", "p_1"), { id: "p_1", kind: "project" });
  assert.deepEqual(sidebarTargetOf("w", "w_1"), {
    id: "w_1",
    kind: "workspace",
  });
  assert.equal(sidebarTargetOf("settings", "x"), undefined);
  assert.equal(sidebarTargetOf(undefined, "x"), undefined);
  assert.equal(sidebarTargetOf("s"), undefined);
});

void test("open rows grow by the rows that are not open yet, and stay the same array otherwise", () => {
  const open = ["workspace:w"];
  assert.equal(expandedWith(open, []), open);
  assert.equal(expandedWith(open, ["workspace:w"]), open);
  assert.deepEqual(expandedWith(open, ["workspace:w", "project:p"]), [
    "workspace:w",
    "project:p",
  ]);
});

/** `count` empty Workspaces whose names sort in order. */
const named = (count: number) =>
  Array.from({ length: count }, (_, position) =>
    workspace(
      `workspace_${String(position)}`,
      `W${String(position).padStart(4, "0")}`,
      [],
    ),
  );

void test("the tree lists the first Workspaces by name and says how many it leaves out", () => {
  const exact = build(
    indexOf({ projects: [], workspaces: named(SIDEBAR_WORKSPACE_CAP) }),
  );
  assert.equal(exact.nodes.length, SIDEBAR_WORKSPACE_CAP);
  assert.equal(exact.note, undefined);
  const over = build(
    indexOf({ projects: [], workspaces: named(SIDEBAR_WORKSPACE_CAP + 1) }),
  );
  assert.equal(over.nodes.length, SIDEBAR_WORKSPACE_CAP);
  assert.equal(over.nodes.at(-1)?.label, "W0099");
  assert.equal(
    over.note,
    "Showing the first 100 of 101 Workspaces. Search to open the rest.",
  );
  assert.equal(over.entries.size, SIDEBAR_WORKSPACE_CAP);
});

/** 100 empty Workspaces, then "Zulu" past the cap with the one Project and Sessions. */
const pastTheCap = () =>
  indexOf({
    projects: [project("project_api", "API")],
    sessions: many(2),
    workspaces: [
      ...named(SIDEBAR_WORKSPACE_CAP),
      workspace("workspace_zulu", "Zulu", ["project_api"]),
    ],
  });

void test("the Workspace of the open page follows the capped list, for a Workspace, Project or Session page", () => {
  const index = pastTheCap();
  const targets: readonly SidebarTarget[] = [
    { id: "workspace_zulu", kind: "workspace" },
    { id: "project_api", kind: "project" },
    { id: "session_00", kind: "session" },
  ];
  targets.forEach((target) => {
    const tree = build(index, target);
    assert.equal(tree.nodes.length, SIDEBAR_WORKSPACE_CAP + 1);
    assert.equal(tree.nodes.at(-1)?.label, "Zulu");
    assert.equal(tree.nodes.at(-2)?.label, "W0099");
    assert.equal(
      tree.note,
      "Showing the first 100 of 101 Workspaces and the open one. Search to open the rest.",
    );
    assert.equal(
      sidebarSelection(tree, target).selectedId,
      sidebarId(target.kind, target.id),
    );
    onePerRow(tree);
  });
});

void test("a page inside the capped list, or none, adds no Workspace", () => {
  const index = pastTheCap();
  const inside = build(index, { id: "workspace_5", kind: "workspace" });
  const none = build(index);
  [inside, none].forEach((tree) => {
    assert.equal(tree.nodes.length, SIDEBAR_WORKSPACE_CAP);
    assert.equal(
      tree.note,
      "Showing the first 100 of 101 Workspaces. Search to open the rest.",
    );
  });
  const unknown = build(index, { id: "project_missing", kind: "project" });
  assert.equal(unknown.nodes.length, SIDEBAR_WORKSPACE_CAP);
});

void test("an empty column says loading, nothing or empty by the cockpit's status", () => {
  assert.equal(emptyCue("loading"), "Loading Workspaces…");
  assert.equal(emptyCue("ready"), "No Workspaces yet.");
  assert.equal(emptyCue("error"), undefined);
});
