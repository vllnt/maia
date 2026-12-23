import { describe, expect, it } from "vitest";

import type { Route } from "../../preview-shell";
import { entryOf } from "../../testing/session-fixtures";
import { OWNER_LABEL } from "../rows";
import { agentRecordOf } from "../testing/records";

import type { LiveSnapshot } from "./snapshot";
import { controlSessionOf, targetOf, transcriptIdOf } from "./target";

const manager = entryOf({
  id: "session_manager",
  labels: { [OWNER_LABEL]: "operator" },
});
const other = entryOf({ id: "session_other" });

const live: LiveSnapshot = {
  agents: [agentRecordOf({ homeSessionId: "session_other" })],
  byProject: new Map([
    ["project_docs", [other]],
    ["project_web", [manager, other]],
  ]),
  projects: [
    { id: "project_docs", name: "Docs" },
    { id: "project_web", name: "Web" },
  ],
  readAt: 0,
};

const workspaceId = "maia-labs";

describe("targetOf", () => {
  it("sends a Project's chat to its manager, or starts one when it has none", () => {
    const withManager = targetOf(
      { kind: "project", projectId: "project_web", view: "home", workspaceId },
      live,
    );
    expect(transcriptIdOf(withManager)).toBe("session_manager");
    expect(
      targetOf(
        {
          kind: "project",
          projectId: "project_docs",
          view: "home",
          workspaceId,
        },
        live,
      ),
    ).toEqual({ kind: "manager", projectId: "project_docs" });
  });

  it("reaches a Session, a new Session of a Node Project and an Agent's home", () => {
    expect(
      transcriptIdOf(
        targetOf(
          {
            kind: "session",
            projectId: "project_web",
            sessionId: "session_other",
            workspaceId,
          },
          live,
        ),
      ),
    ).toBe("session_other");
    expect(
      targetOf(
        { kind: "new-session", projectId: "project_web", workspaceId },
        live,
      ),
    ).toEqual({ kind: "new", projectId: "project_web" });
    expect(
      transcriptIdOf(
        targetOf({ agentId: "agent_triage", kind: "agent", workspaceId }, live),
      ),
    ).toBe("session_other");
  });

  it("reaches a Project's Session opened at the Workspace's level, so its transcript reads and a message sends", () => {
    const route = {
      kind: "loose-session",
      sessionId: "session_other",
      workspaceId,
    } as const;
    expect(targetOf(route, live)).toEqual({ entry: other, kind: "session" });
    expect(transcriptIdOf(targetOf(route, live))).toBe("session_other");
    expect(
      targetOf({ ...route, sessionId: "session_unknown" }, live),
    ).toBeUndefined();
  });

  it("leaves sample routes to the sample", () => {
    expect(
      targetOf(
        { kind: "project", projectId: "pantry", view: "home", workspaceId },
        live,
      ),
    ).toBeUndefined();
    expect(targetOf({ kind: "new-loose", workspaceId }, live)).toBeUndefined();
    expect(
      targetOf({ agentId: "agent-budget", kind: "agent", workspaceId }, live),
    ).toBeUndefined();
    expect(targetOf(undefined, live)).toBeUndefined();
  });
});

describe("controlSessionOf", () => {
  const route: Route = {
    kind: "session",
    projectId: "project_web",
    sessionId: "session_other",
    workspaceId,
  };

  it("carries the open goal the Session list holds, so a goal set elsewhere moves the bar's snapshot", () => {
    const listed = (goal?: "active" | "paused") => ({
      ...live,
      byProject: new Map([
        [
          "project_web",
          [
            manager,
            goal === undefined
              ? other
              : { ...other, goal: { state: goal, text: "Tidy" } },
          ],
        ],
      ]),
    });
    const before = controlSessionOf(targetOf(route, listed()));
    const after = controlSessionOf(targetOf(route, listed("active")));
    expect(before).toEqual(other.session);
    expect(after).toEqual({ ...other.session, goal: "active" });
    // The goal moved; the Session's revision did not.
    expect(after?.revision).toBe(before?.revision);
  });

  it("has no Session for a route the Node holds none for", () => {
    expect(
      controlSessionOf(targetOf({ ...route, sessionId: "session_gone" }, live)),
    ).toBeUndefined();
  });
});
