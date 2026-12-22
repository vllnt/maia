import { describe, expect, it } from "vitest";

import type { ExecutorKind, Machine, SessionGroup, SessionRow } from "../..";

import {
  byMachine,
  DEFAULT_VIEW,
  executorIdsOf,
  foldedOf,
  groupsOf,
  isChanged,
  isFiltered,
  needsYouCountOf,
  type PanelView,
  unfiltered,
} from "./view";

const RELEASE = { id: "agent-release", name: "Release manager" };
const TRIAGE = { id: "agent-triage", name: "Feedback triage" };

const session = (
  id: string,
  executor: ExecutorKind,
  agent?: SessionRow["agent"],
): SessionRow => ({
  age: "1m",
  ...(agent === undefined ? {} : { agent }),
  executor,
  id,
  result: "",
  status: "idle",
  statusLine: "Ready for your next message",
  title: id,
  when: "1m ago",
});

const GROUPS: readonly SessionGroup[] = [
  {
    id: "needs-you",
    label: "NEEDS YOU",
    sessions: [session("ask", "alpha", TRIAGE), session("broken", "beta")],
  },
  {
    id: "working",
    label: "WORKING",
    sessions: [session("build", "alpha", RELEASE)],
  },
  {
    id: "done",
    label: "DONE",
    sessions: [session("ship", "beta", RELEASE), session("note", "gamma")],
  },
];

const view = (patch: Partial<PanelView>): PanelView => ({
  ...DEFAULT_VIEW,
  ...patch,
});

const idsOf = (groups: ReturnType<typeof groupsOf>) =>
  groups.map(({ id, sessions }) => [id, sessions.map((s) => s.id)]);

describe("groupsOf by status", () => {
  it("keeps the caller's groups and marks only NEEDS YOU as urgent", () => {
    const groups = groupsOf(GROUPS, DEFAULT_VIEW);
    expect(idsOf(groups)).toEqual([
      ["needs-you", ["ask", "broken"]],
      ["working", ["build"]],
      ["done", ["ship", "note"]],
    ]);
    expect(groups.map(({ urgent }) => urgent)).toEqual([true, false, false]);
    expect(groups.map(({ label }) => label)).toEqual([
      "NEEDS YOU",
      "WORKING",
      "DONE",
    ]);
  });

  it("keeps only the Sessions that wait on the person", () => {
    expect(idsOf(groupsOf(GROUPS, view({ needsYou: true })))).toEqual([
      ["needs-you", ["ask", "broken"]],
    ]);
  });

  it("keeps one executor's Sessions and drops the groups it empties", () => {
    expect(idsOf(groupsOf(GROUPS, view({ executor: "beta" })))).toEqual([
      ["needs-you", ["broken"]],
      ["done", ["ship"]],
    ]);
  });

  it("combines both filters", () => {
    expect(
      idsOf(groupsOf(GROUPS, view({ executor: "alpha", needsYou: true }))),
    ).toEqual([["needs-you", ["ask"]]]);
    expect(
      groupsOf(GROUPS, view({ executor: "gamma", needsYou: true })),
    ).toEqual([]);
  });

  it("keeps only the snoozed Sessions, and opens their group while it does", () => {
    const snoozed = {
      id: "snoozed" as const,
      label: "SNOOZED",
      sessions: [session("later", "alpha")],
    };
    const groups = [...GROUPS, snoozed];
    expect(idsOf(groupsOf(groups, view({ snoozed: true })))).toEqual([
      ["snoozed", ["later"]],
    ]);
    expect(isFiltered(view({ snoozed: true }))).toBe(true);
    const folded = new Set(["snoozed", "done"]);
    expect([...foldedOf(folded, view({ snoozed: true }))]).toEqual(["done"]);
    expect(foldedOf(folded, DEFAULT_VIEW)).toBe(folded);
    expect(unfiltered(view({ executor: "beta", snoozed: true }))).toEqual(
      DEFAULT_VIEW,
    );
  });

  it("returns nothing for no groups", () => {
    expect(groupsOf([], DEFAULT_VIEW)).toEqual([]);
  });
});

describe("groupsOf by Agent", () => {
  const byAgent = view({ groupBy: "agent" });

  it("splits by Agent in order of first appearance and puts the rest last", () => {
    const groups = groupsOf(GROUPS, byAgent);
    expect(idsOf(groups)).toEqual([
      ["agent-triage", ["ask"]],
      ["agent-release", ["build", "ship"]],
      ["no-agent", ["broken", "note"]],
    ]);
    expect(groups.map(({ label }) => label)).toEqual([
      "Feedback triage",
      "Release manager",
      "No Agent",
    ]);
    expect(groups.some(({ urgent }) => urgent)).toBe(false);
  });

  it("applies the filters before it splits", () => {
    expect(
      idsOf(groupsOf(GROUPS, view({ groupBy: "agent", needsYou: true }))),
    ).toEqual([
      ["agent-triage", ["ask"]],
      ["no-agent", ["broken"]],
    ]);
  });

  it("has no No Agent section when every Session has an Agent", () => {
    const named: readonly SessionGroup[] = [
      { id: "idle", label: "IDLE", sessions: [session("a", "alpha", RELEASE)] },
    ];
    expect(idsOf(groupsOf(named, byAgent))).toEqual([["agent-release", ["a"]]]);
  });
});

const machine = (id: string): Machine => ({
  executors: [],
  id,
  load: 0,
  name: `${id}-name`,
  online: true,
});

describe("groupsOf by machine", () => {
  const STUDIO = machine("studio");
  const LINUX = machine("linux");
  const placed: readonly SessionGroup[] = [
    {
      id: "needs-you",
      label: "NEEDS YOU",
      sessions: [
        { ...session("ask", "alpha"), machine: LINUX },
        session("loose", "beta"),
      ],
    },
    {
      id: "done",
      label: "DONE",
      sessions: [
        { ...session("ship", "alpha"), machine: STUDIO },
        { ...session("fix", "gamma"), machine: LINUX },
      ],
    },
  ];

  it("splits by machine in order of first appearance and puts the unplaced last", () => {
    const groups = groupsOf(placed, view({ groupBy: "machine" }));
    expect(idsOf(groups)).toEqual([
      ["linux", ["ask", "fix"]],
      ["studio", ["ship"]],
      ["no-machine", ["loose"]],
    ]);
    expect(groups.map(({ label }) => label)).toEqual([
      "linux-name",
      "studio-name",
      "No machine",
    ]);
    expect(groups.some(({ urgent }) => urgent)).toBe(false);
  });

  it("applies the filters before it splits", () => {
    expect(
      idsOf(groupsOf(placed, view({ executor: "gamma", groupBy: "machine" }))),
    ).toEqual([["linux", ["fix"]]]);
  });

  it("has no section for no Sessions, and no No machine section when every Session has one", () => {
    expect(byMachine([])).toEqual([]);
    expect(
      idsOf(byMachine([{ ...session("a", "alpha"), machine: STUDIO }])),
    ).toEqual([["studio", ["a"]]]);
  });
});

describe("executorIdsOf", () => {
  it("reads each kind's executor id from the first row that names one", () => {
    const groups: readonly SessionGroup[] = [
      {
        id: "idle",
        label: "IDLE",
        sessions: [
          session("plain", "gamma"),
          { ...session("a", "alpha"), executorId: "first" },
          { ...session("b", "alpha"), executorId: "second" },
          { ...session("c", "beta"), executorId: "other" },
        ],
      },
    ];
    const ids = executorIdsOf(groups);
    expect(ids.get("alpha")).toBe("first");
    expect(ids.get("beta")).toBe("other");
    expect(ids.has("gamma")).toBe(false);
    expect(executorIdsOf([]).size).toBe(0);
  });
});

describe("the view helpers", () => {
  it("counts the Sessions that wait on the person", () => {
    expect(needsYouCountOf(GROUPS)).toBe(2);
    expect(needsYouCountOf([])).toBe(0);
    expect(needsYouCountOf(GROUPS.slice(1))).toBe(0);
  });

  it("tells a filter from a change of shape", () => {
    expect(isFiltered(DEFAULT_VIEW)).toBe(false);
    expect(isFiltered(view({ compact: true, groupBy: "agent" }))).toBe(false);
    expect(isFiltered(view({ needsYou: true }))).toBe(true);
    expect(isFiltered(view({ executor: "gamma" }))).toBe(true);
  });

  it("notices any change from the opening view", () => {
    expect(isChanged(DEFAULT_VIEW)).toBe(false);
    expect(isChanged(view({ compact: true }))).toBe(true);
    expect(isChanged(view({ groupBy: "agent" }))).toBe(true);
    expect(isChanged(view({ groupBy: "machine" }))).toBe(true);
    expect(isChanged(view({ executor: "beta" }))).toBe(true);
    expect(isChanged(view({ needsYou: true }))).toBe(true);
  });
});

const row = (id: string, status: SessionRow["status"]): SessionRow => ({
  ...session(id, "alpha"),
  status,
});

const withBranch = (id: string, branch?: string): SessionRow => ({
  ...session(id, "alpha"),
  ...(branch === undefined ? {} : { branch }),
});

describe("the review lanes", () => {
  const STATUS: readonly SessionGroup[] = [
    {
      id: "needs-you",
      label: "NEEDS YOU",
      sessions: [row("ask", "needs-you")],
    },
    { id: "working", label: "WORKING", sessions: [row("busy", "running")] },
    {
      id: "idle",
      label: "IDLE",
      sessions: [row("review-me", "idle"), row("quiet", "idle")],
    },
    { id: "done", label: "DONE", sessions: [row("landing", "done")] },
  ];
  const lanes: ReadonlyMap<string, "landing" | "ready"> = new Map([
    ["ask", "ready"],
    ["busy", "landing"],
    ["landing", "landing"],
    ["review-me", "ready"],
  ]);

  it("moves idle and done Sessions with an open pull request into Ready for review and Landing", () => {
    const groups = groupsOf(STATUS, DEFAULT_VIEW, (id) => lanes.get(id));
    expect(
      groups.map(({ id, sessions }) => [id, sessions.map((s) => s.id)]),
    ).toEqual([
      // A Session that waits on the person or runs keeps its status group.
      ["needs-you", ["ask"]],
      ["ready", ["review-me"]],
      ["working", ["busy"]],
      ["landing", ["landing"]],
      ["idle", ["quiet"]],
    ]);
    expect(groups.find(({ id }) => id === "ready")?.label).toBe(
      "Ready for review",
    );
  });

  it("shows the plain status groups without pull request data", () => {
    expect(groupsOf(STATUS, DEFAULT_VIEW).map(({ id }) => id)).toEqual([
      "needs-you",
      "working",
      "idle",
      "done",
    ]);
  });

  it("puts a lane first when its anchor group is empty", () => {
    const groups = groupsOf(
      [{ id: "idle", label: "IDLE", sessions: [row("review-me", "idle")] }],
      DEFAULT_VIEW,
      () => "ready",
    );
    expect(groups.map(({ id }) => id)).toEqual(["ready"]);
  });
});

describe("grouping by branch", () => {
  it("makes one monospace section per branch, then the Sessions without one", () => {
    const groups = groupsOf(
      [
        {
          id: "idle",
          label: "IDLE",
          sessions: [
            withBranch("one", "maia/fix-login"),
            withBranch("two"),
            withBranch("three", "maia/fix-login"),
            withBranch("four", "maia/Docs"),
          ],
        },
      ],
      { ...DEFAULT_VIEW, groupBy: "branch" },
    );
    expect(
      groups.map(({ label, mono, sessions }) => [
        label,
        mono ?? false,
        sessions.map(({ id }) => id),
      ]),
    ).toEqual([
      ["maia/fix-login", true, ["one", "three"]],
      ["maia/Docs", true, ["four"]],
      ["No branch", false, ["two"]],
    ]);
  });
});
