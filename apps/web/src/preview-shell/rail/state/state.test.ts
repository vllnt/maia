import { describe, expect, it } from "vitest";

import type { AgentRow, AgentScope, Project, SessionRow } from "../..";

import {
  activeProjectIdOf,
  agentFaceOf,
  agentRowTargetOf,
  agentsNeedingYouOf,
  decodeExpandChoices,
  elsewhereNeedingYouOf,
  encodeExpandChoices,
  filterProjects,
  initialsOf,
  isActiveTarget,
  isProjectExpanded,
  nextRailIndex,
  projectAgentRowsOf,
  projectMarkOf,
  type RailTarget,
  shownAgentRowsOf,
  treeKeyActionOf,
  withProjectExpanded,
} from "./state";

const session = (
  id: string,
  status: SessionRow["status"] = "idle",
): SessionRow => ({
  age: "1h",
  executor: "alpha",
  id,
  result: "",
  status,
  statusLine: "",
  title: id,
  when: "1h ago",
});

const project = (
  name: string,
  sessions: readonly SessionRow[] = [],
  extra: Partial<Project> = {},
): Project => ({
  avatar: { initial: name.charAt(0), tone: 1 },
  id: name.toLowerCase(),
  name,
  sessions,
  unread: 0,
  ...extra,
});

const agent = (state?: AgentRow["state"]): AgentRow => ({
  id: "a",
  name: " budget reviewer",
  scope: { kind: "project", projectId: "p" },
  ...(state === undefined ? {} : { state }),
});

describe("isActiveTarget", () => {
  const pantry: RailTarget = { kind: "project", projectId: "pantry" };

  it.each([
    [{ kind: "goals" }, { kind: "goals" }, true],
    [{ kind: "goals" }, { kind: "agents" }, false],
    [pantry, pantry, true],
    [pantry, { kind: "project", projectId: "harbor" }, false],
    [{ ...pantry, sessionId: "s1" }, pantry, false],
    [{ ...pantry, sessionId: "s1" }, { ...pantry, sessionId: "s1" }, true],
    [{ ...pantry, sessionId: "s1" }, { ...pantry, sessionId: "s2" }, false],
    [pantry, { ...pantry, sessionId: "s1" }, false],
    [
      { kind: "workspace", workspaceId: "a" },
      { kind: "workspace", workspaceId: "b" },
      false,
    ],
    [undefined, { kind: "settings" }, false],
  ] as const)("compares %j with %j as %s", (active, target, expected) => {
    expect(isActiveTarget(active, target)).toBe(expected);
  });
});

describe("filterProjects", () => {
  const projects = [
    project("Pantry"),
    project("Harbor"),
    project("Sample app"),
  ];

  it("keeps the names that hold the query, ignoring case and spaces", () => {
    expect(filterProjects(projects, "  AR ").map(({ name }) => name)).toEqual([
      "Harbor",
    ]);
  });

  it("keeps every Project for an empty query", () => {
    expect(filterProjects(projects, " ")).toBe(projects);
  });

  it("keeps none when nothing matches", () => {
    expect(filterProjects(projects, "zz")).toEqual([]);
  });
});

describe("projectMarkOf", () => {
  const busy = [
    session("a", "needs-you"),
    session("b", "failed"),
    session("c", "unread"),
  ];

  it("counts the Sessions that need the person or failed", () => {
    expect(projectMarkOf(project("P", busy))).toEqual({
      count: 2,
      kind: "badge",
    });
  });

  it("adds the quiet unread count", () => {
    expect(projectMarkOf(project("P", [], { unread: 1 }))).toEqual({
      count: 1,
      kind: "badge",
    });
  });

  it("dots a Project whose manager Session has news", () => {
    expect(
      projectMarkOf(project("P", [session("c")], { managerUnread: true })),
    ).toEqual({ kind: "unread" });
  });

  it("prefers the count to the dot", () => {
    expect(projectMarkOf(project("P", busy, { managerUnread: true }))).toEqual({
      count: 2,
      kind: "badge",
    });
  });

  it("marks nothing on a quiet Project", () => {
    expect(projectMarkOf(project("P", [session("c")]))).toEqual({
      kind: "none",
    });
  });
});

describe("agentsNeedingYouOf", () => {
  it("counts the Agents waiting on the person", () => {
    expect(
      agentsNeedingYouOf([
        agent("needs-you"),
        agent("working"),
        agent(),
        agent("needs-you"),
      ]),
    ).toBe(2);
  });
});

describe("agentFaceOf", () => {
  it("keeps the avatar and state the Agent carries", () => {
    expect(
      agentFaceOf({
        ...agent("working"),
        avatar: { initial: "R", tone: 3 },
      }),
    ).toEqual({ initial: "R", state: "working", tone: 3 });
  });

  it("falls back to the name's initial, the first tone and idle", () => {
    expect(agentFaceOf(agent())).toEqual({
      initial: "B",
      state: "idle",
      tone: 1,
    });
  });
});

describe("nextRailIndex", () => {
  it.each([
    ["ArrowDown", 2, 3],
    ["ArrowDown", 4, 4],
    ["ArrowUp", 2, 1],
    ["ArrowUp", 0, 0],
    ["Home", 3, 0],
    ["End", 1, 4],
    ["Enter", 1, undefined],
  ] as const)("moves %s from row %i to %s", (key, from, to) => {
    expect(nextRailIndex(5, from, key)).toBe(to);
  });

  it("moves nowhere in an empty rail", () => {
    expect(nextRailIndex(0, 0, "ArrowDown")).toBeUndefined();
  });
});

describe("initialsOf", () => {
  it.each([
    ["Maia Labs", "ML"],
    ["personal", "P"],
    ["  client   work  team ", "CW"],
    ["", "?"],
  ])("gives %j the initials %s", (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });
});

describe("elsewhereNeedingYouOf", () => {
  const workspaces = [
    { id: "a", name: "A", needsYou: 6 },
    { id: "b", name: "B", needsYou: 2 },
    { id: "c", name: "C" },
  ];

  it("adds what waits in the Workspaces not shown", () => {
    expect(elsewhereNeedingYouOf(workspaces, "a")).toBe(2);
    expect(elsewhereNeedingYouOf(workspaces, "c")).toBe(8);
  });

  it("counts nothing with one Workspace", () => {
    expect(
      elsewhereNeedingYouOf([{ id: "a", name: "A", needsYou: 3 }], "a"),
    ).toBe(0);
  });
});

const scoped = (
  id: string,
  scope: AgentScope,
  extra: Partial<AgentRow> = {},
): AgentRow => ({ id, name: id, scope, ...extra });

const own = (projectId: string) => ({ kind: "project", projectId }) as const;
const shared = (...projectIds: readonly string[]) =>
  ({ kind: "workspace", projectIds }) as const;

const pantry = (agents: readonly AgentRow[]): Project => ({
  agents,
  avatar: { initial: "P", tone: 1 },
  id: "pantry",
  name: "Pantry",
  sessions: [],
  unread: 0,
});

describe("projectAgentRowsOf", () => {
  it("lists the default Agent first, then the Project's own, then linked Workspace Agents", () => {
    const rows = projectAgentRowsOf(
      pantry([
        scoped("release", shared("pantry", "harbor")),
        scoped("store-text", own("pantry")),
        scoped("manager", own("pantry"), { isDefault: true }),
      ]),
    );
    expect(rows.map(({ agent: { id }, kind }) => [id, kind])).toEqual([
      ["manager", "default"],
      ["store-text", "project"],
      ["release", "workspace"],
    ]);
  });

  it("leaves out Agents of other Projects and unlinked Workspace Agents", () => {
    const rows = projectAgentRowsOf(
      pantry([
        scoped("budget", own("harbor")),
        scoped("ops", shared("sample-app")),
      ]),
    );
    expect(rows).toEqual([]);
  });

  it("keeps one default Agent and lists each Agent once", () => {
    const first = scoped("m1", own("pantry"), { isDefault: true });
    const rows = projectAgentRowsOf(
      pantry([first, scoped("m2", own("pantry"), { isDefault: true }), first]),
    );
    expect(rows.map(({ agent: { id } }) => id)).toEqual(["m1"]);
  });

  it("lists nothing for a Project without Agents", () => {
    expect(projectAgentRowsOf({ ...pantry([]), agents: undefined })).toEqual(
      [],
    );
  });
});

/** No Agent row is open. */
const none = () => false;

describe("shownAgentRowsOf", () => {
  const rows = Array.from({ length: 9 }, (_, index) => ({
    agent: scoped(`a${String(index)}`, own("pantry")),
    kind: "project" as const,
  }));
  it("keeps the first 5 and counts the rest", () => {
    const { hidden, shown } = shownAgentRowsOf(rows, {
      isActive: none,
      showAll: false,
    });
    expect(shown.map(({ agent: { id } }) => id)).toEqual([
      "a0",
      "a1",
      "a2",
      "a3",
      "a4",
    ]);
    expect(hidden).toBe(4);
  });

  it("keeps the open Agent past the first 5", () => {
    const { hidden, shown } = shownAgentRowsOf(rows, {
      isActive: ({ agent: { id } }) => id === "a7",
      showAll: false,
    });
    expect(shown.map(({ agent: { id } }) => id)).toContain("a7");
    expect(hidden).toBe(3);
  });

  it("lists every row once shown all, and a short list whole", () => {
    expect(
      shownAgentRowsOf(rows, { isActive: none, showAll: true }).shown,
    ).toHaveLength(9);
    expect(
      shownAgentRowsOf(rows.slice(0, 5), { isActive: none, showAll: false }),
    ).toEqual({ hidden: 0, shown: rows.slice(0, 5) });
  });
});

describe("agentRowTargetOf", () => {
  it("opens the Project chat from the default Agent and the Agent's chat from the others", () => {
    const manager = scoped("m", own("pantry"), { isDefault: true });
    const writer = scoped("w", own("pantry"));
    expect(
      agentRowTargetOf("pantry", { agent: manager, kind: "default" }),
    ).toEqual({ kind: "project", projectId: "pantry" });
    expect(
      agentRowTargetOf("pantry", { agent: writer, kind: "project" }),
    ).toEqual({ agentId: "w", kind: "agent" });
  });

  it("highlights only the open Agent", () => {
    expect(
      isActiveTarget(
        { agentId: "w", kind: "agent" },
        { agentId: "w", kind: "agent" },
      ),
    ).toBe(true);
    expect(
      isActiveTarget(
        { agentId: "w", kind: "agent" },
        { agentId: "x", kind: "agent" },
      ),
    ).toBe(false);
    expect(isActiveTarget({ kind: "inbox" }, { kind: "inbox" })).toBe(true);
  });
});

describe("Project expansion", () => {
  it("opens the active Project until the person chooses", () => {
    expect(isProjectExpanded({}, "pantry", "pantry")).toBe(true);
    expect(isProjectExpanded({}, "harbor", "pantry")).toBe(false);
    expect(isProjectExpanded({ pantry: false }, "pantry", "pantry")).toBe(
      false,
    );
    expect(isProjectExpanded({ harbor: true }, "harbor")).toBe(true);
  });

  it("records one choice without touching the others", () => {
    const before = { harbor: true };
    expect(withProjectExpanded(before, "pantry", false)).toEqual({
      harbor: true,
      pantry: false,
    });
    expect(before).toEqual({ harbor: true });
  });

  it("reads the Project of the active target", () => {
    expect(
      activeProjectIdOf({ kind: "project", projectId: "sample-app" }),
    ).toBe("sample-app");
    expect(activeProjectIdOf({ kind: "goals" })).toBeUndefined();
    expect(activeProjectIdOf()).toBeUndefined();
  });

  it("round-trips the stored choices", () => {
    const choices = { harbor: true, pantry: false };
    expect(decodeExpandChoices(encodeExpandChoices(choices))).toEqual(choices);
  });

  it.each([[undefined], ["not json"], ["[true]"], ["null"], ['"pantry"']])(
    "reads %j as no choices",
    (raw) => {
      expect(decodeExpandChoices(raw)).toEqual({});
    },
  );

  it("drops stored entries that are not booleans", () => {
    expect(decodeExpandChoices('{"a":true,"b":"yes","c":1}')).toEqual({
      a: true,
    });
  });
});

describe("treeKeyActionOf", () => {
  it.each([
    ["ArrowRight", { expanded: false, level: 1 }, "expand"],
    ["ArrowRight", { expanded: true, level: 1 }, "first-child"],
    ["ArrowLeft", { expanded: true, level: 1 }, "collapse"],
    ["ArrowLeft", { expanded: false, level: 1 }, undefined],
    ["ArrowLeft", { level: 2 }, "parent"],
    ["ArrowRight", { level: 2 }, undefined],
    ["ArrowDown", { expanded: true, level: 1 }, undefined],
    ["Enter", { level: 2 }, undefined],
  ] as const)("maps %s on %j to %s", (key, row, action) => {
    expect(treeKeyActionOf(key, row)).toBe(action);
  });
});
