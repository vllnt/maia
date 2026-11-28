import { describe, expect, it } from "vitest";

import { inboxMockOf } from "../testing/inbox";
import { PERSONAL_DATA, PREVIEW_DATA } from "../testing/workspace";

import { inboxItemsOf, inboxPath } from "./queue";
import { inboxBadgeOf } from "./triage";

import { waitingOf } from "..";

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
