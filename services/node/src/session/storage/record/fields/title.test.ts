import { MAX_SESSION_TITLE_LENGTH, sessionSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  defaultSessionTitle,
  forkSessionTitle,
  managerSessionTitle,
} from "./title.js";

const session = {
  createdAt: "2026-10-03T10:00:00.000Z",
  id: "session_1",
  projectId: "project_1",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: "2026-10-03T10:00:00.000Z",
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;

describe("a Session's default title", () => {
  it("is the first line with text, its spaces collapsed", () => {
    expect(defaultSessionTitle("Fix the build\nthen run the tests")).toBe(
      "Fix the build",
    );
    expect(defaultSessionTitle("\n   \r\n  Review   the\tdiff  \n")).toBe(
      "Review the diff",
    );
    expect(defaultSessionTitle("bell\u0007 and\u0085next")).toBe(
      "bell and next",
    );
  });

  it("is absent for a turn without text", () => {
    expect(defaultSessionTitle(" \n\t\r\n")).toBeUndefined();
  });

  it("is cut to the title bound on a whole character, with an ellipsis", () => {
    const long = defaultSessionTitle(`${"word ".repeat(30)}end`);
    expect(long?.length).toBeLessThanOrEqual(MAX_SESSION_TITLE_LENGTH);
    expect(long?.endsWith("word…")).toBe(true);
    const astral = defaultSessionTitle("😀".repeat(60));
    expect(astral?.length).toBe(MAX_SESSION_TITLE_LENGTH - 1);
    expect(astral?.endsWith("😀…")).toBe(true);
  });

  it("is always a title the protocol accepts", () => {
    expect(
      [
        "x".repeat(MAX_SESSION_TITLE_LENGTH),
        `${"y".repeat(MAX_SESSION_TITLE_LENGTH - 1)} z`,
        "  tabs\tand\u2028separators  ",
        "😀".repeat(60),
      ].map(
        (text) =>
          sessionSchema.safeParse({
            ...session,
            title: defaultSessionTitle(text),
          }).success,
      ),
    ).toEqual([true, true, true, true]);
  });
});

describe("a manager's default title", () => {
  it("joins the Project name and the owner", () => {
    expect(managerSessionTitle("Maia", "ana")).toBe("Maia · ana");
  });

  it("keeps the whole owner and cuts the Project name to the bound", () => {
    const owner = "o".repeat(64);
    const title = managerSessionTitle("P".repeat(200), owner);
    expect(title).toHaveLength(MAX_SESSION_TITLE_LENGTH);
    expect(title.endsWith(` · ${owner}`)).toBe(true);
    expect(title.startsWith("PPPP")).toBe(true);
    expect(title).toContain("…");
    expect(managerSessionTitle("P".repeat(200), owner)).toBe(title);
  });
});

describe("a fork's title", () => {
  it("is its source's title marked as a fork", () => {
    expect(forkSessionTitle("Fix the build")).toBe("Fix the build (fork)");
  });

  it("stays its source's title for a fork of a fork", () => {
    expect(forkSessionTitle("Fix the build (fork)")).toBe(
      "Fix the build (fork)",
    );
  });

  it("cuts a long source title so the mark stays within the bound", () => {
    const title = forkSessionTitle("T".repeat(MAX_SESSION_TITLE_LENGTH));
    expect(title).toHaveLength(MAX_SESSION_TITLE_LENGTH);
    expect(title.endsWith("… (fork)")).toBe(true);
    expect(sessionSchema.safeParse({ ...session, title }).success).toBe(true);
  });
});
