import type { Session, SessionGitStatusResult } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import type { PrBadge } from "../../review";

import {
  EARLIER_PAGE,
  earlierPageOf,
  lineageOf,
  sessionTabOf,
  type SessionTabReading,
} from "./model";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

const session = (id: string, fields: Partial<Session> = {}): Session => ({
  createdAt: "2026-12-06T11:00:00.000Z",
  id,
  projectId: "project_one",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: "2026-12-06T11:00:00.000Z",
  workspaceId: "workspace_one",
  workspaceRevision: "1",
  ...fields,
});

const GIT: SessionGitStatusResult = {
  ahead: 3,
  baseRef: "main",
  baseRevision: "a".repeat(40),
  behind: 1,
  branch: "maia/session-tab",
  changedFiles: 2,
  dirty: true,
  headRevision: "0123456789abcdef0123456789abcdef01234567",
  method: "session.git.status",
  observedAt: "2026-12-06T11:59:00.000Z",
  sessionId: "session_one",
  upstream: { ahead: 0, behind: 2, name: "origin/maia/session-tab" },
};

const PR: PrBadge = {
  allowedAuthors: [],
  linkId: "link_one",
  number: 289,
  observation: {
    checks: { failed: 1, passed: 4, pending: 0 },
    headSha: "b".repeat(40),
    mergeable: "mergeable",
    observedAt: "2026-12-06T11:58:00.000Z",
    state: "open",
  },
  repository: "example/repo",
  revision: "1",
  summary: { draft: true, state: "open", title: "A Session's card" },
  url: "https://example.com/example/repo/pull/289",
  watching: false,
};

const FULL: SessionTabReading = {
  children: {
    earlier: [
      session("child_old", {
        createdAt: "2026-12-04T12:00:00.000Z",
        state: "stopped",
        title: "Old run",
      }),
    ],
    more: false,
    running: [
      session("child_live", {
        createdAt: "2026-12-06T11:57:00.000Z",
        state: "running",
        title: "Live run",
      }),
    ],
  },
  diff: { deletions: 4, insertions: 16, totalFiles: 3 },
  git: GIT,
  now: NOW,
  placement: {
    capacity: { activeSessions: 2, maximumActiveSessions: 8 },
  },
};

describe("sessionTabOf", () => {
  it("shows the saved tool set and registered MCP names", () => {
    expect(
      sessionTabOf({
        now: NOW,
        toolSet: { mcpServers: ["docs"], tools: ["board", "mailbox"] },
      }).details,
    ).toEqual([["Tool set", "board, mailbox · MCP: docs"]]);
    expect(sessionTabOf({ now: NOW, toolSet: { tools: [] } }).details).toEqual([
      ["Tool set", "Core only"],
    ]);
    expect(sessionTabOf({ now: NOW, toolSet: {} }).details).toEqual([
      ["Tool set", "Node defaults"],
    ]);
  });

  it("builds every section from what the Node gave", () => {
    expect(sessionTabOf(FULL, "build-box", [PR])).toEqual({
      branch: [
        ["Branch", "maia/session-tab"],
        ["Head", "0123456"],
        ["Base", "main: 3 ahead, 1 behind"],
        ["Upstream", "origin/maia/session-tab: 0 ahead, 2 behind"],
      ],
      changes: [
        ["Lines", "+16 −4"],
        ["Files", "3"],
      ],
      details: [],
      lineage: {
        earlier: [["2 d ago", "Old run"]],
        more: false,
        running: [["3 min ago", "Live run"]],
      },
      node: [
        ["Name", "build-box"],
        ["Sessions", "2 of 8 active"],
      ],
      pullRequests: [
        {
          checks: "failed",
          number: 289,
          repository: "example/repo",
          state: "draft",
          title: "A Session's card",
          url: "https://example.com/example/repo/pull/289",
        },
      ],
    });
  });

  it("leaves out each line the Node did not give, and never fills one in", () => {
    const { ahead, baseRevision, behind, branch, upstream, ...bare } = GIT;
    expect([ahead, baseRevision, behind, branch, upstream]).not.toContain(
      undefined,
    );
    const tab = sessionTabOf({ git: bare, now: NOW });
    expect(tab.branch).toEqual([["Head", "0123456"]]);
    expect(tab.node).toEqual([]);
    expect(tab.pullRequests).toEqual([]);
    expect(tab.changes).toEqual([]);
    expect(tab.lineage).toEqual({ earlier: [], more: false, running: [] });
    expect(
      sessionTabOf({ ...FULL, git: { ...GIT, upstream: { name: "origin/x" } } })
        .branch,
    ).toContainEqual(["Upstream", "origin/x"]);
    expect(sessionTabOf(FULL, "  ").node).toEqual([
      ["Sessions", "2 of 8 active"],
    ]);
  });

  it("gives an unread pull request no state and no checks dot", () => {
    const { observation, summary, ...unread } = PR;
    expect([observation, summary]).not.toContain(undefined);
    expect(sessionTabOf(FULL, undefined, [unread]).pullRequests).toEqual([
      {
        number: 289,
        repository: "example/repo",
        url: "https://example.com/example/repo/pull/289",
      },
    ]);
  });
});

/** The child `index` minutes before the 23rd, in `state`. */
const childOf = (index: number, state: Session["state"]) =>
  session(`child_${String(index).padStart(2, "0")}`, {
    createdAt: new Date(NOW - (23 - index) * 60_000).toISOString(),
    state,
  });

describe("lineageOf and earlierPageOf", () => {
  // The Node lists each state filter oldest first, as `session.list` does.
  const many = {
    earlier: Array.from({ length: 22 }, (_, index) => childOf(index, "failed")),
    more: true,
    running: [childOf(22, "waiting-approval")],
  };

  it("lists the running and the earlier children the Node gave, newest first", () => {
    const lineage = lineageOf(many, NOW);
    expect(lineage.running.map(([, title]) => title)).toEqual(["child_22"]);
    expect(lineage.earlier.map(([, title]) => title).slice(0, 2)).toEqual([
      "child_21",
      "child_20",
    ]);
    expect(lineage.earlier).toHaveLength(22);
    expect(lineage.more).toBe(true);
    expect(lineage.earlier[0]).toEqual(["2 min ago", "child_21"]);
  });

  it("pages the earlier children, one page at a time and held in range", () => {
    const { earlier } = lineageOf(many, NOW);
    const first = earlierPageOf(earlier, 0);
    expect(first).toEqual({
      page: 0,
      pages: 3,
      rows: earlier.slice(0, EARLIER_PAGE),
    });
    expect(first.rows[0]?.[1]).toBe("child_21");
    const last = earlierPageOf(earlier, 2);
    expect(last.rows.map(([, title]) => title)).toEqual([
      "child_01",
      "child_00",
    ]);
    expect(earlierPageOf(earlier, 9)).toEqual(last);
    expect(earlierPageOf(earlier, -1)).toEqual(first);
    expect(earlierPageOf([], 0)).toEqual({ page: 0, pages: 1, rows: [] });
  });

  it("has no lineage for a Session the Node listed no children of", () => {
    expect(lineageOf(undefined, NOW)).toEqual({
      earlier: [],
      more: false,
      running: [],
    });
  });
});
