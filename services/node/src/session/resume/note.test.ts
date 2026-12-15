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
      answered: [],
      limit: 3,
      resumeNumber: 2,
      stop: "unplanned",
    });
    expect(note.split("\n")[0]).toBe(
      "Maia Node restarted, turn resumed: automatic resume 2 of 3 allowed in the last hour.",
    );
    expect(note).toContain("the result of what was running is unknown");
    expect(note).toContain("Nobody has written to this Session since.");
    expect(note).toContain("Do not repeat an action that changes something");
  });

  it("says that the Node stopped when nobody planned the stop", () => {
    const note = resumeNote({
      actions: [],
      answered: [],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
    });
    expect(note).toContain(
      "The Maia Node stopped while your turn was running.",
    );
    expect(note).not.toContain("update");
  });

  it("says that an update restarted the Node while the Session was busy", () => {
    const note = resumeNote({
      actions: [],
      answered: [],
      limit: 3,
      resumeNumber: 1,
      stop: "update",
    });
    expect(note.split("\n")[2]).toBe(
      "An update restarted the Maia Node while this Session was busy with your turn. Your work on it was cut off, so the result of what was running is unknown. Nobody has written to this Session since.",
    );
    expect(note).not.toContain("stopped while");
  });

  it("says that the agent restarted when its process ended while the Node ran", () => {
    const note = resumeNote({
      actions: [],
      answered: [],
      limit: 3,
      resumeNumber: 1,
      stop: "agentExited",
    });
    const lines = note.split("\n");
    expect(lines[0]).toBe(
      "Agent restarted, turn resumed: automatic resume 1 of 3 allowed in the last hour.",
    );
    expect(lines[2]).toBe(
      "The agent's process ended while your turn was running. Your work on it was cut off, so the result of what was running is unknown. Nobody has written to this Session since.",
    );
    expect(note).not.toContain("Maia Node");
  });

  it("admits that actions without approval are not recorded", () => {
    const note = resumeNote({
      actions: [],
      answered: [],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
    });
    expect(note).toContain("no record of an approved action");
    expect(note).not.toContain("may or may not have finished");
  });

  it("lists the approved actions that may or may not have finished", () => {
    const note = resumeNote({
      actions: [action(1), action(2)],
      answered: [],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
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
      answered: [],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
    });
    expect(note.match(/^- command: /gmu)).toHaveLength(MAX_NOTE_ACTIONS);
    expect(note).toContain("- and more approved actions in that turn");
  });

  it("quotes an action on one line, cut to a bounded length", () => {
    const long = `deploy\nthe   build ${"x".repeat(MAX_NOTE_ACTION_CHARACTERS * 2)}`;
    const note = resumeNote({
      actions: [action(1, long)],
      answered: [],
      limit: 3,
      resumeNumber: 1,
      stop: "unplanned",
    });
    const line =
      note.split("\n").find((entry) => entry.startsWith("- command:")) ?? "";
    expect(line.startsWith("- command: deploy the build x")).toBe(true);
    expect(line.endsWith("...")).toBe(true);
    expect(line).toHaveLength(
      "- command: ".length + MAX_NOTE_ACTION_CHARACTERS + "...".length,
    );
  });

  describe("requests a person answered after the stop", () => {
    it("says nothing about answers when no request was answered", () => {
      const note = resumeNote({
        actions: [],
        answered: [],
        limit: 3,
        resumeNumber: 1,
        stop: "unplanned",
      });
      expect(note).not.toContain("answered these requests");
      expect(note).not.toContain("request the same action again");
    });

    it("names the answered requests and asks for the same request, unchanged", () => {
      const note = resumeNote({
        actions: [action(1)],
        answered: [action(2), action(3)],
        limit: 3,
        resumeNumber: 1,
        stop: "unplanned",
      });
      expect(note).toContain(
        "A person answered these requests after the stop:\n- command: Run step 2\n- command: Run step 3",
      );
      expect(note).toContain("request the same action again, unchanged");
      expect(note).toContain("Any change makes it a new request.");
      expect(note.indexOf("Run step 1")).toBeLessThan(
        note.indexOf("answered these requests"),
      );
      expect(note.endsWith("Then continue the work of this turn.")).toBe(true);
    });

    it("lists at most five answered requests and says when there are more", () => {
      const note = resumeNote({
        actions: [],
        answered: Array.from({ length: MAX_NOTE_ACTIONS + 1 }, (_, index) =>
          action(index + 1),
        ),
        limit: 3,
        resumeNumber: 1,
        stop: "unplanned",
      });
      expect(note.match(/^- command: /gmu)).toHaveLength(MAX_NOTE_ACTIONS);
      expect(note).toContain("- and more answered requests");
    });
  });
});
