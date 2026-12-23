import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../../../testing/workspace";
import { subjectOf } from "../../lookup";
import { ignore, markup, PANTRY } from "../testing/view-fixture";

describe("ConversationView composer and picker", () => {
  it("shows the placeholder, the attach button and the send button", () => {
    const html = markup(PANTRY);
    expect(html).toContain('placeholder="Ask a question or start a task..."');
    expect(html).toContain('aria-label="Attach');
    expect(html).toContain('aria-label="Send message"');
  });

  it("disables send on an empty draft and enables it on text", () => {
    expect(markup(PANTRY)).toMatch(
      /aria-label="Send message"[^>]*disabled=""/u,
    );
    expect(markup(PANTRY, {}, "Hello")).not.toMatch(
      /aria-label="Send message"[^>]*disabled=""/u,
    );
  });

  it("names the model and the effort in a chip beside Send, with the harness for a screen reader", () => {
    const html = markup(PANTRY);
    expect(html).toContain(
      'aria-label="Model L · Medium, Claude Code. Change model and effort"',
    );
    expect(html).toMatch(
      /Change model and effort"[\s\S]*aria-label="Send message"/u,
    );
  });

  it("shows the machine as a header chip and keeps it out of the meta line", () => {
    const html = markup(PANTRY);
    expect(html).toContain(
      'aria-label="Runs on studio-mac, online. Machine menu"',
    );
    expect(html).toContain(">Claude Code · Model L · Medium</span>");
  });

  it("leads a new chat's picker with Auto and shows no header chip", () => {
    const html = markup({ kind: "new", projectId: "pantry" });
    expect(html).toContain('title="Auto · Claude Code · Model L · Medium');
    expect(html).not.toContain("Machine menu");
  });

  it("sets a move receipt in the transcript as a status line", () => {
    const subject = subjectOf(PREVIEW_DATA, PANTRY);
    if (subject === undefined) throw new Error("The subject must exist.");
    const html = markup(PANTRY, {
      subject: {
        ...subject,
        messages: [
          ...subject.messages,
          {
            id: "moved",
            kind: "receipt",
            text: "Moved from studio-mac to build-linux-1 by AR",
          },
        ],
      },
    });
    expect(html).toContain("Moved from studio-mac to build-linux-1 by AR");
    expect(html).toMatch(/role="status"[^>]*>\s*<span[^>]*>Moved from/u);
  });

  it("shows the picker as text when no options exist", () => {
    const html = markup(PANTRY, { pickerOptions: undefined });
    expect(html).toContain('aria-label="Runs on');
    expect(html).not.toContain("Change model and effort");
  });
});

describe("ConversationView while a turn runs", () => {
  it("sends a typed draft while a turn runs, with no second Stop button", () => {
    const html = markup(
      { kind: "session", sessionId: "sample-app-time-line" },
      { onStop: ignore, onToggleMode: ignore },
      "Also check the week view",
    );
    expect(html).not.toContain('aria-label="Stop"');
    expect(html).toMatch(/aria-label="Send message"(?![^>]*disabled="")/u);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Working: Running the day view tests");
  });

  it("names Send as a steer once the person switched the mode", () => {
    const html = markup(
      { kind: "session", sessionId: "sample-app-time-line" },
      { onStop: ignore, onToggleMode: ignore, sendMode: "steer" },
      "Use the fake clock",
    );
    expect(html).toContain('aria-label="Steer the running turn"');
    expect(html).toContain('aria-pressed="true"');
  });

  it("lists the queued messages over the composer, each with Send now, Edit and Remove", () => {
    const html = markup(
      { kind: "session", sessionId: "sample-app-time-line" },
      {
        queueActions: {
          onEdit: ignore,
          onPromote: ignore,
          onReadText: ignore,
          onRemove: ignore,
        },
        queued: [
          { id: "turn_q1", revision: "1", text: "Then the month view" },
          {
            id: "turn_q2",
            problem: "That message already started, so it was not removed.",
            revision: "1",
            text: "And the year view",
          },
        ],
      },
    );
    expect(html).toContain('aria-label="2 queued"');
    expect(
      ["Send now", "Edit queued message", "Remove queued message"].filter(
        (action) =>
          !html.includes(`aria-label="${action}: Then the month view"`),
      ),
    ).toEqual([]);
    expect(html).toContain(
      "That message already started, so it was not removed.",
    );
  });
});

describe("ConversationView composer actions", () => {
  it("shows one busy button while Send or Stop is on its way", () => {
    const sending = markup(PANTRY, { sending: true }, "Fix it");
    expect(sending).toMatch(
      /aria-busy="true" aria-label="Sending message"[^>]*disabled=""/u,
    );
    const stopping = markup(PANTRY, { stopping: true }, "Next");
    expect(stopping).toMatch(
      /aria-busy="true" aria-label="Stopping"[^>]*disabled=""/u,
    );
    expect(stopping).not.toContain('aria-label="Send message"');
  });

  it("keeps Send disabled when the Session has moved on but Resume has not returned", () => {
    const html = markup(
      PANTRY,
      {
        control: {
          busy: true,
          onCancel: ignore,
          onConfirm: ignore,
          onPause: ignore,
          onResume: ignore,
          resuming: true,
        },
      },
      "Continue",
    );
    expect(html).toMatch(
      /aria-busy="true" aria-label="Resuming Session"[^>]*disabled=""/u,
    );
    expect(html).not.toContain('aria-label="Send message"');
  });

  it("replaces the stopped row with Resume in the composer, or Send when there is a draft", () => {
    const control = {
      action: "resume",
      busy: false,
      label: "Stopped",
      onCancel: ignore,
      onConfirm: ignore,
      onPause: ignore,
      onResume: ignore,
    } as const;
    const empty = markup(PANTRY, { control });
    expect(empty).not.toContain('aria-label="Session state"');
    expect(empty).toMatch(
      /<textarea[^>]*aria-label="Message"[\s\S]*aria-label="Resume"/u,
    );
    expect(empty).not.toContain('aria-label="Send message"');
    const draft = markup(PANTRY, { control }, "Continue");
    expect(draft).not.toContain('aria-label="Resume"');
    expect(draft).toContain('aria-label="Send message"');
  });
});

describe("ConversationView slash commands", () => {
  it("opens the menu when the draft starts with a slash", () => {
    const html = markup(
      PANTRY,
      { onCommand: ignore, onOpenPanel: ignore },
      "/",
    );
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="combobox"');
  });

  it.each(["/new", "/task", "/agent", "/routine", "/sessions", "/settings"])(
    "lists %s in the menu",
    (name) => {
      expect(
        markup(PANTRY, { onCommand: ignore, onOpenPanel: ignore }, "/"),
      ).toContain(name);
    },
  );

  it("lists /goal only where the Session's goal is in reach", () => {
    const commands = { onCommand: ignore, onOpenPanel: ignore };
    expect(markup(PANTRY, commands, "/")).not.toContain("/goal");
    expect(markup(PANTRY, { ...commands, sessionGoal: true }, "/")).toContain(
      "/goal",
    );
  });

  it("narrows the menu to what the draft starts", () => {
    const html = markup(
      PANTRY,
      { onCommand: ignore, onOpenPanel: ignore },
      "/ta",
    );
    expect(html).toContain("/task");
    expect(html).not.toContain("/routine");
  });

  it("offers only panel commands when only panels open", () => {
    const html = markup(PANTRY, { onOpenPanel: ignore }, "/");
    expect(html).toContain("/settings");
    expect(html).toContain("/sessions");
    expect(html).not.toContain("/goal");
  });

  it("shows no menu when no command can run", () => {
    const html = markup(PANTRY, {}, "/");
    expect(html).not.toContain('role="listbox"');
    expect(html).not.toContain('role="combobox"');
  });

  it("shows no menu for ordinary text", () => {
    expect(
      markup(PANTRY, { onCommand: ignore, onOpenPanel: ignore }, "hello"),
    ).not.toContain('role="listbox"');
  });
});
