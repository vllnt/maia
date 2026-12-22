import { describe, expect, it } from "vitest";

import type { AgentRow, PreviewData } from "../..";
import { workspaceDataOf } from "../../testing/workspace";
import { centreChatOf } from "../routes";

import {
  sendMessage,
  TITLE_MAX,
  titleOf,
  withSessionMachine,
  withWorkspaceSuggestions,
} from "./state";

const agent = (id: string): AgentRow => ({
  id,
  name: id,
  scope: { kind: "workspace", projectIds: [] },
});

const DATA: PreviewData = {
  agents: [agent("scout")],
  assistant: agent("assistant"),
  conversations: {
    pantry: [{ id: "m1", kind: "assistant", text: "Hello" }],
  },
  picker: { effort: "High", model: "Model" },
  projects: [
    {
      avatar: { initial: "P", tone: 1 },
      id: "pantry",
      name: "Pantry",
      sessions: [],
      unread: 0,
    },
  ],
  usage: [],
};

const W = { workspaceId: "home" } as const;
const HOME = {
  ...W,
  kind: "project",
  projectId: "pantry",
  view: "home",
} as const;

describe("titleOf", () => {
  it("takes the first line with its spaces collapsed", () => {
    expect(titleOf("  fix   the  sync \nmore detail")).toBe("fix the sync");
  });

  it("cuts a long line with an ellipsis", () => {
    const title = titleOf("a".repeat(100));
    expect(title).toHaveLength(TITLE_MAX);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("sendMessage", () => {
  it("starts a running Session from a New Session and opens it", () => {
    const result = sendMessage(
      DATA,
      { ...W, kind: "new-session", projectId: "pantry" },
      { seq: 7, text: "Add dark mode\nwith a toggle" },
    );
    expect(result.route).toEqual({
      ...W,
      kind: "session",
      projectId: "pantry",
      sessionId: "local-s7",
    });
    expect(result.data.projects[0]?.sessions[0]).toMatchObject({
      id: "local-s7",
      status: "running",
      title: "Add dark mode",
    });
    expect(result.data.conversations["local-s7"]).toEqual([
      { id: "local-m7", kind: "person", text: "Add dark mode\nwith a toggle" },
    ]);
    expect(centreChatOf(result.data, result.route)?.show).toEqual({
      kind: "session",
      sessionId: "local-s7",
    });
  });

  it("starts a Session in no Project from a New Session without one", () => {
    const result = sendMessage(
      DATA,
      { ...W, kind: "new-loose" },
      { seq: 2, text: "Plan the trip" },
    );
    expect(result.route).toEqual({
      ...W,
      kind: "loose-session",
      sessionId: "local-s2",
    });
    expect(result.data.looseSessions?.[0]?.title).toBe("Plan the trip");
    expect(result.data.projects).toBe(DATA.projects);
  });

  it("leaves a started conversation to the view", () => {
    const result = sendMessage(DATA, HOME, { seq: 1, text: "hi" });
    expect(result).toEqual({ data: DATA, route: HOME });
  });

  it("changes nothing for blank text or an unknown Project", () => {
    const blank = { ...W, kind: "new-session", projectId: "pantry" } as const;
    expect(sendMessage(DATA, blank, { seq: 1, text: "  " }).data).toBe(DATA);
    const gone = { ...W, kind: "new-session", projectId: "gone" } as const;
    expect(sendMessage(DATA, gone, { seq: 1, text: "x" }).route).toBe(gone);
  });
});

describe("withWorkspaceSuggestions", () => {
  const base = workspaceDataOf("maia-labs");
  if (base === undefined) throw new Error("The mock has no maia-labs.");

  it("names this Workspace's first Project, never another's", () => {
    const personal = workspaceDataOf("personal");
    if (personal === undefined) throw new Error("The mock has no Personal.");
    const first = personal.projects[0]?.name ?? "";
    const suggestions =
      withWorkspaceSuggestions(personal).assistant?.suggestions ?? [];
    expect(suggestions).toContain(`Start a Session in ${first}`);
    expect(suggestions.join(" ")).not.toContain(
      first === "Pantry" ? "Harbor" : "Pantry",
    );
  });

  it("names no Project in a Workspace with none", () => {
    const empty = withWorkspaceSuggestions({ ...base, projects: [] });
    expect(empty.assistant?.suggestions).toContain("Start a Session");
  });
});

describe("withSessionMachine", () => {
  const base = workspaceDataOf("maia-labs");
  if (base === undefined) throw new Error("The mock has no maia-labs.");
  const to = {
    executors: [],
    id: "spare",
    load: 0,
    name: "Spare box",
    online: true,
  };

  it("moves that Session alone, in a Project or in none", () => {
    const pantry = base.projects.find(({ id }) => id === "pantry");
    const [first, second] = pantry?.sessions ?? [];
    if (first === undefined || second === undefined)
      throw new Error("Pantry needs two Sessions.");
    const moved = withSessionMachine(base, first.id, to);
    const sessions =
      moved.projects.find(({ id }) => id === "pantry")?.sessions ?? [];
    expect(sessions.find(({ id }) => id === first.id)?.machine).toBe(to);
    expect(sessions.find(({ id }) => id === second.id)).toBe(second);
    const loose = { ...base, looseSessions: [{ ...first, id: "loose" }] };
    expect(
      withSessionMachine(loose, "loose", to).looseSessions?.[0]?.machine,
    ).toBe(to);
  });

  it("keeps the data as it was for a Session it does not hold", () => {
    expect(withSessionMachine(base, "gone", to)).toEqual(base);
  });
});
