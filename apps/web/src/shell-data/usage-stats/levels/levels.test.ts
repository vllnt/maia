import { EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { entryOf } from "../../../testing/session-fixtures";
import { agentRecordOf } from "../../testing/records";
import { SESSION_SET_BOUND } from "../read";

import { levelUsageOf, usageSessionOf, type UsageSnapshot } from "./levels";

const home = entryOf({
  executor: { connectionId: "connection_one", kind: EXECUTOR_IDS.codex },
  id: "session_home",
  projectId: "project_web",
  title: "Triage chat",
});
const child = entryOf({
  id: "session_child",
  parentSessionId: "session_home",
  projectId: "project_docs",
});
const other = entryOf({ id: "session_other", projectId: "project_web" });

const live: UsageSnapshot = {
  agents: [agentRecordOf({ homeSessionId: "session_home" })],
  byProject: new Map([
    ["project_docs", [child]],
    ["project_web", [home, other]],
  ]),
  projects: [
    { id: "project_docs", name: "Docs" },
    { id: "project_web", name: "Web" },
  ],
  workspaces: [
    { id: "workspace_labs", projectIds: ["project_docs", "project_web"] },
  ],
};

const idsOf = (usage: ReturnType<typeof levelUsageOf>) =>
  usage.kind === "set" ? usage.sessions.map(({ id }) => id) : usage.kind;

/** A snapshot whose Project `project_web` lists `count` Sessions. */
const withWeb = (count: number): UsageSnapshot => ({
  ...live,
  byProject: new Map([
    ["project_docs", [child]],
    [
      "project_web",
      Array.from({ length: count }, (_, index) =>
        entryOf({ id: `session_${String(index)}`, projectId: "project_web" }),
      ),
    ],
  ]),
});

describe("the Sessions a usage level covers", () => {
  it("covers one Session with the fields its reads depend on", () => {
    expect(
      levelUsageOf(live, { kind: "session", sessionId: "session_home" }),
    ).toEqual({ kind: "session", session: usageSessionOf(home.session) });
    expect(usageSessionOf(home.session)).toEqual({
      executor: { connectionId: "connection_one", kind: EXECUTOR_IDS.codex },
      id: "session_home",
      projectId: "project_web",
    });
  });

  it("covers a Project's, an Agent's and a Workspace's Sessions", () => {
    expect(
      idsOf(levelUsageOf(live, { kind: "project", projectId: "project_web" })),
    ).toEqual(["session_home", "session_other"]);
    expect(
      idsOf(levelUsageOf(live, { agentId: "agent_triage", kind: "agent" })),
    ).toEqual(["session_child", "session_home"]);
    expect(
      idsOf(
        levelUsageOf(live, {
          kind: "workspace",
          workspaceId: "workspace_labs",
        }),
      ),
    ).toEqual(["session_child", "session_home", "session_other"]);
  });

  it("names a set's Sessions by their titles and its Projects by their names", () => {
    const usage = levelUsageOf(live, {
      kind: "project",
      projectId: "project_web",
    });
    if (usage.kind !== "set") throw new Error("expected a set");
    expect(usage.names.session?.("session_home")).toBe("Triage chat");
    expect(usage.names.project?.("project_web")).toBe("Web");
  });

  it("gives an Agent with no chat yet no Sessions, and zero figures", () => {
    const quiet: UsageSnapshot = { ...live, agents: [agentRecordOf()] };
    expect(
      idsOf(levelUsageOf(quiet, { agentId: "agent_triage", kind: "agent" })),
    ).toEqual([]);
  });

  it("shows a gap past the bound, and one when a list runs past its page", () => {
    const past = levelUsageOf(withWeb(SESSION_SET_BOUND + 1), {
      kind: "project",
      projectId: "project_web",
    });
    expect(past.kind === "missing" && past.gap.title).toBe(
      "No usage total for this Project yet",
    );
    const longWeb: UsageSnapshot = {
      ...withWeb(100),
      more: { sessions: new Set(["project_web"]) },
    };
    const paged = levelUsageOf(longWeb, {
      kind: "workspace",
      workspaceId: "workspace_labs",
    });
    expect(paged.kind === "missing" && paged.gap.body).toContain(
      "runs past them",
    );
    // The Agent's own Sessions sit in short lists, but a child could sit in the long one.
    expect(
      levelUsageOf(longWeb, { agentId: "agent_triage", kind: "agent" }).kind,
    ).toBe("missing");
    // A list read to its last page is whole at any length: the bound alone holds it back.
    const whole = levelUsageOf(withWeb(100), {
      kind: "workspace",
      workspaceId: "workspace_labs",
    });
    expect(whole.kind === "missing" && whole.gap.body).not.toContain(
      "runs past them",
    );
  });

  it("says when the Node lists no such Session, Project, Agent or Workspace", () => {
    expect(
      levelUsageOf(live, { kind: "session", sessionId: "session_gone" }).kind,
    ).toBe("missing");
    expect(
      levelUsageOf(live, { kind: "project", projectId: "project_gone" }).kind,
    ).toBe("missing");
    expect(
      levelUsageOf(live, { agentId: "agent_gone", kind: "agent" }).kind,
    ).toBe("missing");
    expect(
      levelUsageOf(live, { kind: "workspace", workspaceId: "workspace_gone" })
        .kind,
    ).toBe("missing");
  });
});
