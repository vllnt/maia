import { describe, expect, it } from "vitest";

import { groupSessions } from "../../preview-shell";
import { inboxBadgeOf, inboxItemsOf } from "../../preview-shell/inbox";
import { projectMarkOf } from "../../preview-shell/rail";
import { needsYouCountOf } from "../../preview-shell/sessions-panel";
import { notificationsOf, unreadCountOf } from "../../preview-shell/topbar";
import { entryOf, FIXTURE_AT } from "../../testing/session-fixtures";

import {
  avatarOf,
  managerOf,
  otherSessionsOf,
  OWNER_LABEL,
  projectOf,
} from "./project";

const NOW = Date.parse(FIXTURE_AT);
const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const manager = entryOf({
  createdAt: at(60),
  id: "session_manager",
  labels: { [OWNER_LABEL]: "operator" },
  status: "idle",
  updatedAt: at(5),
});
const older = entryOf({
  createdAt: at(90),
  id: "session_old_manager",
  labels: { [OWNER_LABEL]: "operator" },
  updatedAt: at(90),
});
const child = entryOf({
  createdAt: at(30),
  id: "session_child",
  parentSessionId: "session_manager",
  status: "question",
  updatedAt: at(2),
});
const loose = entryOf({
  createdAt: at(10),
  id: "session_loose",
  status: "working",
  updatedAt: at(10),
});

describe("managerOf", () => {
  it("takes the newest top-level Session with an owner label", () => {
    expect(managerOf([older, child, manager, loose])?.session.id).toBe(
      "session_manager",
    );
  });

  it("finds none when no top-level Session carries an owner, so the chat starts one", () => {
    expect(managerOf([loose, child])).toBeUndefined();
    const labelledChild = entryOf({
      labels: { [OWNER_LABEL]: "operator" },
      parentSessionId: "session_parent",
    });
    expect(managerOf([labelledChild])).toBeUndefined();
  });
});

describe("otherSessionsOf", () => {
  it("lists every Session but the manager, newest activity first", () => {
    expect(
      otherSessionsOf([manager, loose, child], "session_manager").map(
        ({ session }) => session.id,
      ),
    ).toEqual(["session_child", "session_loose"]);
  });
});

describe("avatarOf", () => {
  it("draws the name's initial on a tone that stays with the id", () => {
    const avatar = avatarOf({ id: "project_one", name: "web fixture" });
    expect(avatar.initial).toBe("W");
    expect([1, 2, 3, 4]).toContain(avatar.tone);
    expect(avatarOf({ id: "project_one", name: "Other" }).tone).toBe(
      avatar.tone,
    );
  });
});

describe("projectOf", () => {
  it("shows the Project's Sessions but its manager, with no quiet count of its own", () => {
    const done = entryOf({
      id: "session_done",
      latestTurnId: "turn_done",
      status: "done",
      updatedAt: at(40),
    });
    const project = projectOf(
      { id: "project_one", name: "Web fixture" },
      [manager, child, loose, done],
      { now: NOW, results: new Map([["turn_done", "Heard: done"]]) },
    );
    expect(project.name).toBe("Web fixture");
    expect(project.sessions.map(({ id }) => id)).toEqual([
      "session_child",
      "session_loose",
      "session_done",
    ]);
    expect(project.sessions[2]?.result).toBe("Heard: done");
    expect(project.unread).toBe(0);
    expect(project.managerSessionId).toBe("session_manager");
  });

  it("names no manager Session before the Project chat's first message", () => {
    expect(
      projectOf({ id: "project_one", name: "Web fixture" }, [child], {
        now: NOW,
        results: new Map(),
      }).managerSessionId,
    ).toBeUndefined();
  });
});

describe("what waits on you", () => {
  const waiting = [
    entryOf({
      id: "session_question",
      prompt: {
        approvalId: "approval_question",
        expiresAt: at(-60),
        kind: "question",
      },
      status: "question",
    }),
    entryOf({
      id: "session_approval",
      prompt: {
        approvalId: "approval_command",
        expiresAt: at(-60),
        kind: "command",
      },
      status: "approval",
    }),
    // A plan-mode Session that finished its turn: its plan waits for the person's go.
    entryOf({
      id: "session_plan",
      latestTurnState: "completed",
      permission: "plan",
      state: "idle",
      status: "idle",
    }),
    entryOf({
      failure: { code: "worker_start_failed", message: "Crashed." },
      id: "session_failed",
      state: "failed",
      status: "error",
    }),
  ];
  const resting = entryOf({
    id: "session_idle",
    state: "idle",
    status: "idle",
  });
  const project = projectOf(
    { id: "project_one", name: "Web fixture" },
    [...waiting, resting],
    { now: NOW },
  );
  const items = inboxItemsOf({ projects: [project] }, "workspace_one");

  it("is counted the same by the rail, the NEEDS YOU group, the Inbox and the bell", () => {
    const counts = {
      bell: unreadCountOf(
        notificationsOf(items, {
          href: "/inbox",
          nameOf: (actorId) => actorId,
          now: FIXTURE_AT,
        }),
      ),
      inbox: inboxBadgeOf(items),
      panel: needsYouCountOf(groupSessions(project.sessions)),
      rail: projectMarkOf(project),
    };
    expect(counts).toEqual({
      bell: waiting.length,
      inbox: waiting.length,
      panel: waiting.length,
      rail: { count: waiting.length, kind: "badge" },
    });
  });

  it("counts a finished plan-mode turn as waiting, never as idle", () => {
    expect(
      project.sessions.find(({ id }) => id === "session_plan"),
    ).toMatchObject({
      status: "needs-you",
      statusLine: "Plan ready for your approval",
      waitsFor: { kind: "plan" },
    });
  });

  it("files each waiting Session in the Inbox with what it waits on", () => {
    expect(
      items
        .map(({ kind, place, wait }) => ({
          kind,
          session: place.sessionId,
          wait,
        }))
        .toSorted((left, right) =>
          (left.session ?? "").localeCompare(right.session ?? ""),
        ),
    ).toEqual([
      {
        kind: "approval",
        session: "session_approval",
        wait: { kind: "approval", requestId: "approval_command" },
      },
      { kind: "failure", session: "session_failed", wait: undefined },
      { kind: "approval", session: "session_plan", wait: { kind: "plan" } },
      {
        kind: "question",
        session: "session_question",
        wait: { kind: "question", requestId: "approval_question" },
      },
    ]);
  });
});
