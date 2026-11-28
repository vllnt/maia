import { describe, expect, it } from "vitest";

import { titleWithCount, waitingCountOf } from "./title";

import type { SessionRow } from "..";

const row = (id: string, status: SessionRow["status"]): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status,
  statusLine: "",
  title: id,
  when: "1m ago",
});

const project = (sessions: readonly SessionRow[]) => ({
  avatar: { initial: "P", tone: 1 as const },
  id: "p1",
  name: "Pantry",
  sessions,
  unread: 0,
});

describe("the tab title's count", () => {
  it("adds every Workspace's NEEDS YOU count and the waiting Sessions in no Project", () => {
    expect(
      waitingCountOf({
        looseSessions: [row("l1", "needs-you"), row("l2", "running")],
        projects: [project([row("a", "needs-you")])],
        workspaces: [
          { id: "w1", name: "One", needsYou: 1 },
          { id: "w2", name: "Two", needsYou: 2 },
          { id: "w3", name: "Three" },
        ],
      }),
    ).toBe(4);
  });

  it("counts the open data with waitingOf when the data lists no Workspace", () => {
    expect(
      waitingCountOf({
        projects: [
          project([
            row("a", "needs-you"),
            row("b", "failed"),
            row("c", "done"),
          ]),
        ],
      }),
    ).toBe(2);
  });

  it("puts the count in front of the title, replaces an old one, and drops it at zero", () => {
    expect(titleWithCount("Maia", 3)).toBe("(3) Maia");
    expect(titleWithCount("(3) Maia", 1)).toBe("(1) Maia");
    expect(titleWithCount("(2) Inbox · Maia", 0)).toBe("Inbox · Maia");
    expect(titleWithCount("Maia", 0)).toBe("Maia");
  });
});
