import { describe, expect, it } from "vitest";

import { resumeNote } from "./note.js";
import { MAX_NOTE_ACTION_CHARACTERS, MAX_NOTE_ACTIONS } from "./policy.js";

const action = (index: number, summary = `Run step ${String(index)}`) => ({
  kind: "command",
  summary,
});

describe("automatic resume note", () => {
  it("says which resume this is and what is unknown", () => {
    const note = resumeNote({
      actions: [],
      limit: 3,
      resumeNumber: 2,
      stop: "unplanned",
      waiting: [],
    });
    expect(note.split("\n")[0]).toBe(
      "Maia automatic resume 2 of 3 allowed in the last hour.",
    );
    expect(note).toContain("its result is unknown");
    expect(note).toContain("Nobody has written to this Session since.");
    expect(note).toContain("Do not repeat an action that changes something");
  });

  it("says that a stop nobody planned came without warning", () => {
    const note = resumeNote({
      actions: [],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
      waiting: [],
    });
    expect(note).toContain(
      "Maia stopped without warning while your previous turn was running.",
    );
    expect(note).not.toContain("update");
  });

  it("says that an update restarted the Node while the Session was busy", () => {
    const note = resumeNote({
      actions: [],
      limit: 3,
      resumeNumber: 1,
      stop: "update",
      waiting: [],
    });
    expect(note.split("\n")[2]).toBe(
      "An update restarted the Maia Node while this Session was busy with your previous turn. That turn was cut off, so its result is unknown. Nobody has written to this Session since.",
    );
    expect(note).not.toContain("without warning");
  });

  it("admits that actions without approval are not recorded", () => {
    const note = resumeNote({
      actions: [],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
      waiting: [],
    });
    expect(note).toContain("no record of an approved action");
    expect(note).not.toContain("may or may not have finished");
  });

  it("lists the approved actions that may or may not have finished", () => {
    const note = resumeNote({
      actions: [action(1), action(2)],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
      waiting: [],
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
      stop: "unplanned",
      waiting: [],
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
      stop: "unplanned",
      waiting: [],
    });
    const line =
      note.split("\n").find((entry) => entry.startsWith("- command:")) ?? "";
    expect(line.startsWith("- command: deploy the build x")).toBe(true);
    expect(line.endsWith("...")).toBe(true);
    expect(line).toHaveLength(
      "- command: ".length + MAX_NOTE_ACTION_CHARACTERS + "...".length,
    );
  });

  describe("requests still waiting for a person", () => {
    it("says nothing about waiting when no request waits", () => {
      const note = resumeNote({
        actions: [],
        limit: 3,
        resumeNumber: 1,
        stop: "unplanned",
        waiting: [],
      });
      expect(note).not.toContain("still waiting");
      expect(note).not.toContain("request the same action again");
    });

    it("names the waiting actions and asks for the same request, unchanged", () => {
      const note = resumeNote({
        actions: [action(1)],
        limit: 3,
        resumeNumber: 1,
        stop: "unplanned",
        waiting: [action(2), action(3)],
      });
      expect(note).toContain(
        "Actions you asked a person about that are still waiting for the answer:\n- command: Run step 2\n- command: Run step 3",
      );
      expect(note).toContain("request the same action again, unchanged");
      expect(note).toContain("Any change makes it a new request.");
      expect(note.indexOf("Run step 1")).toBeLessThan(
        note.indexOf("still waiting for the answer"),
      );
      expect(
        note.endsWith("Then continue the work of your previous turn."),
      ).toBe(true);
    });

    it("lists at most five waiting actions and says when there are more", () => {
      const note = resumeNote({
        actions: [],
        limit: 3,
        resumeNumber: 1,
        stop: "unplanned",
        waiting: Array.from({ length: MAX_NOTE_ACTIONS + 1 }, (_, index) =>
          action(index + 1),
        ),
      });
      expect(note.match(/^- command: /gmu)).toHaveLength(MAX_NOTE_ACTIONS);
      expect(note).toContain("- and more actions waiting for an answer");
    });

    it("quotes a waiting action on one line, cut to a bounded length", () => {
      const long = `deploy\nthe   build ${"x".repeat(MAX_NOTE_ACTION_CHARACTERS * 2)}`;
      const note = resumeNote({
        actions: [],
        limit: 3,
        resumeNumber: 1,
        stop: "unplanned",
        waiting: [action(1, long)],
      });
      const line =
        note.split("\n").find((entry) => entry.startsWith("- command:")) ?? "";
      expect(line).toHaveLength(
        "- command: ".length + MAX_NOTE_ACTION_CHARACTERS + "...".length,
      );
    });
  });
});
