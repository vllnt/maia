import { describe, expect, it } from "vitest";

import type { SessionRow, SessionStatus } from "../..";

import {
  type Click,
  isPlainClick,
  sessionRowsOf,
  type SessionsData,
} from "./widget-rows";

const session = (id: string, status: SessionStatus): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status,
  statusLine: "",
  title: id,
  when: "now",
});

const data: SessionsData = {
  agentSessions: { helper: [session("c", "running"), session("e", "failed")] },
  looseSessions: [session("d", "running")],
  projects: [
    { sessions: [session("a", "running"), session("b", "done")] },
    { sessions: [session("c", "running")] },
  ],
};

const idsOf = (rows: readonly SessionRow[]) => rows.map(({ id }) => id);

describe("the Sessions a widget shows", () => {
  it("are every Session the shell follows, each once", () => {
    expect(idsOf(sessionRowsOf(data, { source: "sessions" }))).toStrictEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("keep the statuses the binding names, across Projects, Agents and no Project", () => {
    expect(
      idsOf(sessionRowsOf(data, { source: "sessions", status: ["running"] })),
    ).toStrictEqual(["a", "c", "d"]);
    expect(
      idsOf(
        sessionRowsOf(data, { source: "sessions", status: ["failed", "done"] }),
      ),
    ).toStrictEqual(["b", "e"]);
  });

  it("are none when nothing matches", () => {
    expect(
      sessionRowsOf({ projects: [] }, { source: "sessions", status: ["idle"] }),
    ).toStrictEqual([]);
  });
});

const click = (changes: Partial<Click> = {}): Click => ({
  altKey: false,
  button: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...changes,
});

describe("isPlainClick", () => {
  it("takes the plain left click for the shell", () => {
    expect(isPlainClick(click())).toBe(true);
  });

  it("leaves a click with a modifier or another button to the browser", () => {
    const others = [
      click({ altKey: true }),
      click({ ctrlKey: true }),
      click({ metaKey: true }),
      click({ shiftKey: true }),
      click({ button: 1 }),
      click({ button: 2 }),
    ];
    expect(others.map(isPlainClick)).toStrictEqual(others.map(() => false));
  });
});
