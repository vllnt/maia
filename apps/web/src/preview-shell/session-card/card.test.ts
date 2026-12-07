import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { describe, expect, it } from "vitest";

import type { PrBadge } from "../review";

import {
  cardNodeOf,
  cardPullRequestOf,
  cardStatusOf,
  listedSessionOf,
  projectNameOf,
  sessionCardOf,
} from "./card";

import type { SessionRow } from "..";

const session = {
  status: "running",
  title: "Fix the sync",
  when: "19m ago",
} as const satisfies Pick<SessionRow, "status" | "title" | "when">;

const pr = (overrides: Partial<PrBadge> = {}): PrBadge => ({
  allowedAuthors: [],
  linkId: "link_one",
  number: 12,
  repository: "acme/shop",
  revision: "1",
  url: "https://example.test/acme/shop/pull/12",
  watching: false,
  ...overrides,
});

const summary = (
  state: "closed" | "merged" | "open",
  draft = false,
): NonNullable<PrBadge["summary"]> => ({
  draft,
  state,
  title: "Keep the sync from dropping rows",
});

describe("a Session's card", () => {
  it("shows every line the page read", () => {
    expect(
      sessionCardOf({
        model: "model-large",
        node: "This machine",
        project: "Web",
        pullRequests: [pr({ summary: summary("open") })],
        session: { ...session, executorId: EXECUTOR_IDS.pi },
      }),
    ).toEqual({
      activity: "19m ago",
      harness: "Pi",
      model: "model-large",
      node: "This machine",
      project: "Web",
      pullRequests: [
        {
          number: 12,
          repository: "acme/shop",
          state: "open",
          title: "Keep the sync from dropping rows",
          url: "https://example.test/acme/shop/pull/12",
        },
      ],
      status: "Working",
      title: "Fix the sync",
    });
  });

  it("names the tool groups and MCP servers the Session started with, and none it did not choose", () => {
    expect(
      sessionCardOf({
        mcpServers: ["echo"],
        session,
        tools: ["board", "mailbox"],
      }),
    ).toMatchObject({ mcpServers: "echo", tools: "board, mailbox" });
    const card = sessionCardOf({ mcpServers: [], session, tools: [] });
    expect(card).toMatchObject({ mcpServers: "None", tools: "Core only" });
    expect(sessionCardOf({ session })).not.toHaveProperty("tools");
    expect(sessionCardOf({ session })).not.toHaveProperty("mcpServers");
  });

  it("leaves out each line the page did not read, and never fills one in", () => {
    expect(
      sessionCardOf({
        model: "",
        node: " ",
        session: { ...session, when: "" },
      }),
    ).toEqual({ pullRequests: [], status: "Working", title: "Fix the sync" });
  });

  it("names each status in words", () => {
    expect(
      (
        ["running", "needs-you", "failed", "done", "idle", "unread"] as const
      ).map(cardStatusOf),
    ).toEqual(["Working", "Needs you", "Failed", "Finished", "Ready", "Ready"]);
  });
});

describe("the Node on the card", () => {
  it("takes the shell's name for its own Node first, then the host name the Node gives", () => {
    expect(cardNodeOf("This machine", "build-box")).toBe("This machine");
    expect(cardNodeOf(undefined, "build-box")).toBe("build-box");
    expect(cardNodeOf(" ", " build-box ")).toBe("build-box");
  });

  it("names no Node when neither the shell nor the Node names one", () => {
    expect(cardNodeOf()).toBeUndefined();
    expect(cardNodeOf("", "")).toBeUndefined();
  });
});

describe("a pull request on the card", () => {
  it("takes the watch's last state before the code host's, and reads an open draft as a draft", () => {
    expect(
      cardPullRequestOf(pr({ summary: summary("open", true) })).state,
    ).toBe("draft");
    expect(cardPullRequestOf(pr({ summary: summary("merged") })).state).toBe(
      "merged",
    );
    expect(
      cardPullRequestOf(pr({ summary: summary("closed", true) })).state,
    ).toBe("closed");
    expect(
      cardPullRequestOf(
        pr({
          observation: {
            checks: { failed: 0, passed: 1, pending: 0 },
            headSha: "a".repeat(40),
            mergeable: "mergeable",
            observedAt: "2026-11-26T10:00:00.000Z",
            state: "merged",
          },
          summary: summary("open"),
        }),
      ).state,
    ).toBe("merged");
  });

  it("keeps the number alone when the Node has read neither its state nor its title", () => {
    expect(cardPullRequestOf(pr())).toEqual({
      number: 12,
      repository: "acme/shop",
      url: "https://example.test/acme/shop/pull/12",
    });
  });
});

describe("where a card finds its Session", () => {
  const listed = {
    ...session,
    age: "19m",
    executor: "beta",
    id: "session_a",
    result: "",
    statusLine: "",
  } as const satisfies SessionRow;
  const loose = { ...listed, id: "session_loose" };
  const data = {
    looseSessions: [loose],
    projects: [{ name: "Web", sessions: [listed] }],
  };

  it("names the Project that lists the Session, and none for a loose one", () => {
    expect(projectNameOf(data.projects, "session_a")).toBe("Web");
    expect(projectNameOf(data.projects, "session_loose")).toBeUndefined();
  });

  it("finds a listed Session in a Project or outside one, and none the page does not list", () => {
    expect(listedSessionOf(data, "session_a")).toBe(listed);
    expect(listedSessionOf(data, "session_loose")).toBe(loose);
    expect(listedSessionOf(data, "session_other")).toBeUndefined();
  });
});
