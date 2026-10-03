import { MAX_SESSION_TITLE_LENGTH, sessionSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { defaultSessionTitle } from "./title.js";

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
