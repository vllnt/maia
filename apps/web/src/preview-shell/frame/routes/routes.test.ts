import { describe, expect, it } from "vitest";

import {
  type PreviewData,
  type SessionRow,
  waitingOf,
  waitsOnYou,
} from "../..";

import {
  centreChatOf,
  conversationDataOf,
  NO_PROJECT_ID,
  panelOf,
  type Route,
  sessionRouteOf,
} from "./index";
import { DATA, session, W } from "./testing/routes-fixture";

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
