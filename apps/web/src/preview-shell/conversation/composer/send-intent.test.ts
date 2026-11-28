import { describe, expect, it } from "vitest";

import {
  actionOf,
  ANSWER_PLACEHOLDER,
  type ComposerAction,
  DEFAULT_PLACEHOLDER,
  enterIntent,
  leavesComposer,
  otherMode,
  placeholderOf,
  RUNNING_PLACEHOLDERS,
  textToSend,
} from "./send-intent";

const press = (
  key: string,
  extra: { composing?: boolean; shift?: boolean } = {},
) => ({
  isComposing: extra.composing ?? false,
  key,
  shiftKey: extra.shift ?? false,
});

describe("actionOf", () => {
  it("sends when the field has text, whether or not a turn runs", () => {
    expect(actionOf("hello")).toBe("send");
    expect(actionOf("next")).toBe("send");
  });

  it("stays idle for an empty or blank field", () => {
    expect(actionOf("")).toBe("idle");
    expect(actionOf(" \n\t ")).toBe("idle");
  });

  it("stays idle for a command that still needs its text, or a message on its way", () => {
    expect(actionOf("/goal", true)).toBe("idle");
  });
});

describe("enterIntent", () => {
  it("sends on a plain Enter when there is something to send, a running turn too", () => {
    expect(enterIntent(press("Enter"), "send")).toBe("send");
    expect(enterIntent(press("Enter"), "send", { running: true })).toBe("send");
  });

  it.each<ComposerAction>(["idle", "send"])(
    "lets Shift+Enter break the line while the action is %s",
    (action) => {
      expect(enterIntent(press("Enter", { shift: true }), action)).toBe(
        "default",
      );
    },
  );

  it("leaves an Enter that confirms an input-method composition alone", () => {
    expect(enterIntent(press("Enter", { composing: true }), "send")).toBe(
      "default",
    );
  });

  it("adds no newline on a plain Enter with nothing to send", () => {
    expect(enterIntent(press("Enter"), "idle")).toBe("swallow");
  });

  it("starts in the background on Mod+Enter where the field allows it, and sends elsewhere", () => {
    const command = { ...press("Enter"), metaKey: true };
    const control = { ...press("Enter"), ctrlKey: true };
    expect(enterIntent(command, "send", { background: true })).toBe(
      "background",
    );
    expect(enterIntent(control, "send", { background: true })).toBe(
      "background",
    );
    expect(enterIntent(command, "send")).toBe("send");
    expect(enterIntent(press("Enter"), "send", { background: true })).toBe(
      "send",
    );
    expect(enterIntent(command, "idle", { background: true })).toBe("swallow");
  });

  it("sends with the other mode on Mod+Enter while a turn runs", () => {
    const command = { ...press("Enter"), metaKey: true };
    expect(enterIntent(command, "send", { running: true })).toBe("alternate");
    expect(otherMode("queue")).toBe("steer");
    expect(otherMode("steer")).toBe("queue");
  });

  it("ignores other keys", () => {
    expect(enterIntent(press("a"), "send")).toBe("default");
    expect(enterIntent(press("Escape"), "idle")).toBe("default");
  });
});

describe("textToSend and placeholderOf", () => {
  it("trims the blank space around the draft and keeps inner newlines", () => {
    expect(textToSend("  one\ntwo \n")).toBe("one\ntwo");
  });

  it("invites an answer while a question waits", () => {
    expect(placeholderOf({ kind: "question", question: "Which?" })).toBe(
      ANSWER_PLACEHOLDER,
    );
    expect(placeholderOf({ kind: "idle" })).toBe(DEFAULT_PLACEHOLDER);
  });

  it("says what Enter does while a turn runs", () => {
    expect(placeholderOf({ kind: "working" })).toBe(RUNNING_PLACEHOLDERS.queue);
    expect(placeholderOf({ kind: "working" }, "steer")).toBe(
      RUNNING_PLACEHOLDERS.steer,
    );
  });
});

const ESC = {
  altKey: false,
  ctrlKey: false,
  isComposing: false,
  key: "Escape",
  metaKey: false,
  shiftKey: false,
};

describe("Esc in the composer", () => {
  it("hands the focus back on a bare Esc, never during a composition or with a modifier", () => {
    expect(leavesComposer(ESC)).toBe(true);
    expect(leavesComposer({ ...ESC, isComposing: true })).toBe(false);
    expect(leavesComposer({ ...ESC, shiftKey: true })).toBe(false);
    expect(leavesComposer({ ...ESC, key: "g" })).toBe(false);
  });
});
