import { describe, expect, it } from "vitest";

import { resumeNote } from "./note.js";
import { MAX_NOTE_ACTION_CHARACTERS, MAX_NOTE_ACTIONS } from "./policy.js";

const action = (index: number, summary = `Run step ${String(index)}`) => ({
  kind: "command",
  summary,
});

describe("automatic resume note", () => {
  it("says which resume this is and what is unknown", () => {
    const note = resumeNote({ actions: [], limit: 3, resumeNumber: 2 });
    expect(note.split("\n")[0]).toBe(
      "Maia automatic resume 2 of 3 allowed in the last hour.",
    );
    expect(note).toContain("its result is unknown");
    expect(note).toContain("Nobody has written to this Session since.");
    expect(note).toContain("Do not repeat an action that changes something");
  });

  it("admits that actions without approval are not recorded", () => {
    const note = resumeNote({ actions: [], limit: 3, resumeNumber: 1 });
    expect(note).toContain("no record of an approved action");
    expect(note).not.toContain("may or may not have finished");
  });

  it("lists the approved actions that may or may not have finished", () => {
    const note = resumeNote({
      actions: [action(1), action(2)],
      limit: 3,
      resumeNumber: 1,
    });
    expect(note).toContain(
      "Approved actions that may or may not have finished:",
    );
    expect(note).toContain("- command: Run step 1\n- command: Run step 2");
    expect(note).not.toContain("and more approved actions");
  });

  it("lists at most five actions and says when there are more", () => {
    const note = resumeNote({
      actions: Array.from({ length: MAX_NOTE_ACTIONS + 1 }, (_, index) =>
        action(index + 1),
      ),
      limit: 3,
      resumeNumber: 1,
    });
    expect(note.match(/^- command: /gmu)).toHaveLength(MAX_NOTE_ACTIONS);
    expect(note).toContain("- and more approved actions in that turn");
  });

  it("quotes an action on one line, cut to a bounded length", () => {
    const long = `deploy\nthe   build ${"x".repeat(MAX_NOTE_ACTION_CHARACTERS * 2)}`;
    const note = resumeNote({
      actions: [action(1, long)],
      limit: 3,
      resumeNumber: 1,
    });
    const line =
      note.split("\n").find((entry) => entry.startsWith("- command:")) ?? "";
    expect(line.startsWith("- command: deploy the build x")).toBe(true);
    expect(line.endsWith("...")).toBe(true);
    expect(line).toHaveLength(
      "- command: ".length + MAX_NOTE_ACTION_CHARACTERS + "...".length,
    );
  });
});
