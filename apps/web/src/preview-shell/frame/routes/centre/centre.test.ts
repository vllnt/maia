import { describe, expect, it } from "vitest";

import type { PreviewData, SessionRow } from "../../..";
import type { Route } from "../address";
import { DATA, session, W } from "../testing/routes-fixture";

import { centreChatOf, draftRouteOf } from "./centre";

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
