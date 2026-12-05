import { describe, expect, it } from "vitest";

import { inboxMockOf } from "../testing/inbox";
import { PERSONAL_DATA, PREVIEW_DATA } from "../testing/workspace";

import { inboxItemsOf, inboxPath, runningOf } from "./queue";
import { inboxBadgeOf } from "./triage";

import { waitingOf, withWaitingCounts } from "..";

describe("the Node's Inbox", () => {
  it("lists the Sessions that wait on the person, and counts them", () => {
    expect(inboxItemsOf({ projects: [] }, "node")).toEqual([]);
    const waiting = waitingOf(PREVIEW_DATA).length;
    expect(waiting).toBeGreaterThan(0);
    expect(inboxBadgeOf(inboxItemsOf(PREVIEW_DATA, "maia-labs"))).toBe(waiting);
  });

  it("quotes a failed Session's plain line and folds the Node's raw words apart", () => {
    const [item] = inboxItemsOf(
      {
        projects: [
          {
            avatar: { initial: "W", tone: 1 },
            id: "web",
            name: "Web",
            sessions: [
              {
                age: "1h",
                detail:
                  "The integration authorization reached its maximum unsettled permits.",
                executor: "beta",
                id: "untitled",
                result: "",
                status: "failed",
                statusLine: "Stopped: the Node was busy",
                title: "Untitled session",
                when: "1h ago",
              },
            ],
            unread: 0,
          },
        ],
      },
      "node",
    );
    expect(item?.actorId).toBe("Untitled session");
    expect(item?.detail).toBe("Stopped: the Node was busy");
    expect(item?.nodeWords).toBe(
      "The integration authorization reached its maximum unsettled permits.",
    );
  });
});

const row = (
  id: string,
  status: "done" | "failed" | "needs-you" | "running",
  marks: { readonly archived?: true } = {},
) => ({
  age: "1h",
  executor: "beta" as const,
  id,
  result: "",
  status,
  statusLine: "",
  title: `Title ${id}`,
  when: "1h ago",
  ...marks,
});
const entry = (
  id: string,
  kind:
    | "confirmation"
    | "failed_turn"
    | "finished_session"
    | "question"
    | "secret_request",
  sessionId?: string,
) => ({
  at: "2026-12-04T10:00:00.000Z",
  id,
  kind,
  revision: "2",
  ...(kind === "secret_request" ? { secretName: "API_TOKEN" } : {}),
  ...(sessionId === undefined ? {} : { sessionId }),
});
const data = {
  inbox: [
    entry("inbox_a", "question", "s1"),
    entry("inbox_b", "finished_session", "s2"),
    entry("inbox_c", "confirmation"),
    entry("inbox_d", "failed_turn", "s3"),
    entry("inbox_e", "secret_request", "s2"),
  ],
  projects: [
    {
      avatar: { initial: "W", tone: 1 as const },
      id: "web",
      name: "Web",
      sessions: [
        row("s1", "needs-you"),
        row("s2", "done"),
        row("s3", "failed", { archived: true }),
      ],
      unread: 0,
    },
  ],
};

describe("the Node's own Inbox items", () => {
  it("lists what no waiting Session stands for, with the item Done and Snooze change", () => {
    const items = inboxItemsOf(data, "node");
    expect(
      items.map(({ actorId, id, kind, node, place }) => [
        id,
        kind,
        actorId,
        node?.id,
        place.sessionId,
        place.projectId,
      ]),
    ).toEqual([
      ["session:s1", "question", "Title s1", undefined, "s1", "web"],
      ["inbox:inbox_b", "finished", "Title s2", "inbox_b", "s2", "web"],
      ["inbox:inbox_c", "proposal", "A bot", "inbox_c", undefined, undefined],
      ["inbox:inbox_e", "secret", "Title s2", "inbox_e", "s2", "web"],
    ]);
    expect(items[3]?.summary).toBe("asks for the secret API_TOKEN");
    // The detail pane answers it by this name (`secret.set.*`); no other item names one.
    expect(items.map(({ secretName }) => secretName)).toStrictEqual([
      undefined,
      undefined,
      undefined,
      "API_TOKEN",
    ]);
    expect(inboxBadgeOf(items)).toBe(4);
  });

  it("counts the same items on the rail's Inbox badge", () => {
    expect(withWaitingCounts({ ...data, inboxUnread: 0 }).inboxUnread).toBe(4);
  });
});

describe("the Inbox's Working section", () => {
  it("lists the running Sessions apart from the items, and counts none of them", () => {
    const running = {
      ...data,
      looseSessions: [row("s6", "running")],
      projects: data.projects.map((project) => ({
        ...project,
        sessions: [
          ...project.sessions,
          row("s4", "running"),
          row("s5", "running", { archived: true }),
        ],
      })),
    };
    expect(
      runningOf(running).map(({ projectId, session }) => [
        session.id,
        projectId,
      ]),
    ).toEqual([
      ["s4", "web"],
      ["s6", undefined],
    ]);
    expect(inboxItemsOf(running, "node")).toEqual(inboxItemsOf(data, "node"));
    expect(runningOf(data)).toEqual([]);
  });
});

describe("the sample Inbox", () => {
  it("counts the open unread items the viewer may see", () => {
    expect(inboxBadgeOf(inboxMockOf("maia-labs"))).toBe(4);
    expect(inboxBadgeOf(inboxMockOf("personal"))).toBe(1);
    expect(inboxBadgeOf(inboxMockOf("client-work"))).toBe(0);
  });

  it("gives each sample Workspace the rail badge its Inbox counts", () => {
    expect(
      [PREVIEW_DATA, PERSONAL_DATA].map(({ inboxUnread = 0 }) => inboxUnread),
    ).toEqual(
      [PREVIEW_DATA, PERSONAL_DATA].map(({ workspaceId = "" }) =>
        inboxBadgeOf(inboxMockOf(workspaceId)),
      ),
    );
  });

  it("never lists an item from a Project the viewer cannot open", () => {
    expect(
      inboxMockOf("maia-labs").some(
        ({ place }) => place.projectId === "payroll",
      ),
    ).toBe(false);
  });

  it("routes to the Workspace's Inbox page", () => {
    expect(inboxPath("maia-labs")).toBe("/preview/w/maia-labs/inbox");
  });
});
