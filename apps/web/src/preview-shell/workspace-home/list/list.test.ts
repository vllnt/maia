import { describe, expect, it } from "vitest";

import type { PreviewData, Project, SessionRow } from "../..";
import { waitingOf } from "../..";

import {
  homeGroupsOf,
  homeRowsOf,
  homeViewOf,
  lastLineOf,
  NO_PROJECT_NAME,
  showsProjectChips,
} from "./list";

const session = (
  id: string,
  status: SessionRow["status"],
  extra: Partial<SessionRow> = {},
): SessionRow => ({
  age: "1h",
  executor: "alpha",
  id,
  result: "",
  status,
  statusLine: "",
  title: id,
  when: "1h ago",
  ...extra,
});

const project = (id: string, sessions: readonly SessionRow[]): Project => ({
  avatar: { initial: id.charAt(0), tone: 1 },
  id,
  name: id.toUpperCase(),
  sessions,
  unread: 0,
});

const data = (
  projects: readonly Project[],
  extra: Partial<PreviewData> = {},
): Pick<PreviewData, "looseSessions" | "projects" | "turns"> => ({
  projects,
  ...extra,
});

describe("homeRowsOf and homeGroupsOf", () => {
  it("lists every Project's Sessions and the loose ones in one list, each with its Project", () => {
    const rows = homeRowsOf(
      data(
        [
          project("web", [session("a", "idle")]),
          project("docs", [session("b", "running")]),
        ],
        {
          looseSessions: [session("c", "done")],
        },
      ),
    );
    expect(
      rows.map(({ projectName, session: { id } }) => [id, projectName]),
    ).toEqual([
      ["a", "WEB"],
      ["b", "DOCS"],
      ["c", NO_PROJECT_NAME],
    ]);
    expect(rows[2]?.projectId).toBeUndefined();
  });

  it("groups as Needs you, Running, Idle, Done, Failed, and drops an empty group", () => {
    const groups = homeGroupsOf(
      homeRowsOf(
        data([
          project("web", [
            session("failed", "failed"),
            session("done", "done"),
            session("unread", "unread"),
            session("run", "running"),
            session("ask", "needs-you"),
          ]),
        ]),
      ),
    );
    expect(
      groups.map(({ id, rows }) => [
        id,
        rows.map(({ session: { id: sid } }) => sid),
      ]),
    ).toEqual([
      ["needs-you", ["ask"]],
      ["running", ["run"]],
      ["idle", ["unread"]],
      ["done", ["done"]],
      ["failed", ["failed"]],
    ]);
  });

  it("sorts each group newest first across Projects; rows without a time go last in input order", () => {
    const groups = homeGroupsOf(
      homeRowsOf(
        data([
          project("web", [
            session("old", "idle", { updatedAt: "2026-11-20T10:00:00Z" }),
            session("none-1", "idle"),
          ]),
          project("docs", [
            session("new", "idle", { updatedAt: "2026-11-27T10:00:00Z" }),
            session("none-2", "idle"),
          ]),
        ]),
      ),
    );
    expect(groups[0]?.rows.map(({ session: { id } }) => id)).toEqual([
      "new",
      "old",
      "none-1",
      "none-2",
    ]);
  });

  it("counts needs-you with the shared waitingOf: failures and questions, as the rail does", () => {
    const shown = data([
      project("web", [
        session("ask", "needs-you"),
        session("failed", "failed"),
        session("idle", "idle"),
      ]),
    ]);
    expect(waitingOf(shown)).toHaveLength(2);
  });
});

describe("lastLineOf", () => {
  it("shows the question of a needs-you Session", () => {
    expect(
      lastLineOf(session("a", "needs-you", { question: "Ship it?\nMore" })),
    ).toBe("Ship it?");
  });

  it("keeps a failed row's status line when it says more than the pill, as a stopped recovery does", () => {
    const [stopped, failed] = homeRowsOf(
      data([
        project("web", [
          session("r", "failed", { statusLine: "Recovery stopped" }),
          session("f", "failed", { statusLine: "Failed" }),
        ]),
      ]),
    );
    expect(stopped?.line).toBe("Recovery stopped");
    expect(failed?.line).toBe("");
  });

  it("shows the first line of a failed turn's error, read from the turns", () => {
    const [row] = homeRowsOf(
      data([project("web", [session("f", "failed")])], {
        turns: {
          f: { kind: "failed", reason: "\nRate limit reached\nretry later" },
        },
      }),
    );
    expect(row?.failure).toBe("Rate limit reached");
    expect(row?.line).toBe("Rate limit reached");
  });

  it("shows the latest answer of an idle or done Session, and nothing when the page read none", () => {
    expect(lastLineOf(session("d", "done", { result: "Merged #12" }))).toBe(
      "Merged #12",
    );
    expect(
      lastLineOf(
        session("i", "idle", { statusLine: "Ready for your next message" }),
      ),
    ).toBe("");
  });

  it("names the Project on each row only when the list holds more than one", () => {
    const rows = homeRowsOf(
      data([project("a", [session("a1", "done")]), project("b", [])], {
        looseSessions: [session("loose", "done")],
      }),
    );
    expect(showsProjectChips(rows)).toBe(true);
    // One Project, or a list filtered to one: no chip.
    const own = rows.filter(({ projectId }) => projectId === "a");
    expect(showsProjectChips(own)).toBe(false);
    expect(showsProjectChips([])).toBe(false);
  });

  it("shows what a running Session does", () => {
    expect(
      lastLineOf(session("r", "running", { statusLine: "Compacting context" })),
    ).toBe("Compacting context");
  });
});

describe("homeViewOf", () => {
  it("says the read failed, never that there are no Sessions", () => {
    expect(homeViewOf({ failed: true, listed: 0, shown: 0 })).toBe("failed");
  });

  it("tells an empty Workspace from a filter that keeps nothing", () => {
    expect(homeViewOf({ failed: false, listed: 0, shown: 0 })).toBe("empty");
    expect(homeViewOf({ failed: false, listed: 3, shown: 0 })).toBe("no-match");
    expect(homeViewOf({ failed: false, listed: 3, shown: 3 })).toBe("list");
  });
});
