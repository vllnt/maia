import { describe, expect, it } from "vitest";

import {
  type CommandKeys,
  GO_WINDOW_MS,
  keyBindingsOf,
  keyLabelOf,
  type KeyPress,
  resolveKey,
} from "./keyboard-map";

/** A command table shaped like the top bar's, with ids the frame does not run mixed in. */
const TABLE: readonly CommandKeys[] = [
  ["about", { keys: [] }],
  ["go-back", { keys: ["Mod", "["] }],
  ["go-composer", { keys: ["G", "C"] }],
  ["go-inbox", { keys: ["G", "I"] }],
  ["go-needs-you", { keys: ["G", "N"] }],
  ["go-projects", { keys: ["G", "P"] }],
  ["go-sessions", { keys: ["G", "S"] }],
  ["inbox-snooze", { keys: ["S"] }],
  ["launcher", { keys: ["Mod", "K"] }],
  ["new-session", { keys: ["N"] }],
  ["new-session-pick", { keys: ["Shift", "N"] }],
  ["shortcuts", { keys: ["?"] }],
  ["toggle-bottom", { keys: ["Mod", "J"] }],
  ["toggle-panel", { keys: ["]"] }],
  ["toggle-rail", { keys: ["["] }],
];
const KEYS = keyBindingsOf(TABLE);

const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
  altKey: false,
  at: 1000,
  ctrlKey: false,
  inTextField: false,
  key,
  metaKey: false,
  ...extra,
});

const resolve = (state: { readonly goAt?: number }, input: KeyPress) =>
  resolveKey(state, input, KEYS);

describe("Shift keys", () => {
  it("runs `Shift N` apart from `N`, and lets other shifted keys reach their plain binding", () => {
    expect(resolve({}, press("n")).action).toBe("new-session");
    expect(resolve({}, press("N", { shiftKey: true })).action).toBe(
      "new-session-pick",
    );
    expect(resolve({}, press("?", { shiftKey: true })).action).toBe(
      "shortcuts",
    );
    expect(
      resolve({}, press("N", { inTextField: true, shiftKey: true })).handled,
    ).toBe(false);
  });
});

describe("keyBindingsOf", () => {
  it("reads G jumps, Mod chords and single keys of the frame's actions alone", () => {
    expect(KEYS.go.get("i")).toBe("go-inbox");
    expect(KEYS.mod.get("k")).toBe("launcher");
    expect(KEYS.plain.get("[")).toBe("toggle-rail");
    expect(KEYS.plain.has("s")).toBe(false);
    expect(KEYS.mod.has("[")).toBe(false);
  });

  it("adds Mod+N and Mod+/ beside the table's keys", () => {
    expect(KEYS.mod.get("n")).toBe("new-session");
    expect(KEYS.mod.get("/")).toBe("shortcuts");
  });
});

describe("resolveKey", () => {
  it.each([
    [press("k", { metaKey: true }), "launcher"],
    [press("k", { ctrlKey: true }), "launcher"],
    [press("K", { ctrlKey: true }), "launcher"],
    [press("j", { metaKey: true }), "toggle-bottom"],
    [press("/", { ctrlKey: true }), "shortcuts"],
    [press("`", { ctrlKey: true }), "focus-terminal"],
    [press("`", { metaKey: true }), "focus-terminal"],
  ] as const)("maps a Mod chord to %#", (input, action) => {
    expect(resolve({}, input)).toEqual({ action, handled: true, state: {} });
  });

  it("opens the launcher and the bottom dock from a text field", () => {
    expect(
      resolve({}, press("k", { inTextField: true, metaKey: true })).action,
    ).toBe("launcher");
    expect(
      resolve({}, press("j", { ctrlKey: true, inTextField: true })).action,
    ).toBe("toggle-bottom");
  });

  it.each([
    ["[", "toggle-rail"],
    ["]", "toggle-panel"],
    ["?", "shortcuts"],
    ["n", "new-session"],
    ["N", "new-session"],
  ] as const)("maps %s outside a text field to %s", (key, action) => {
    expect(resolve({}, press(key))).toEqual({
      action,
      handled: true,
      state: {},
    });
  });

  it("lets single keys through inside a text field", () => {
    ["[", "]", "?", "n", "g"].forEach((key) => {
      expect(resolve({}, press(key, { inTextField: true }))).toEqual({
        handled: false,
        state: {},
      });
    });
  });

  it("opens New Session on Mod+N where the browser hands it over", () => {
    expect(resolve({}, press("n", { ctrlKey: true })).action).toBe(
      "new-session",
    );
  });

  it("lets the browser keep the chords it reserves", () => {
    ["t", "w", "l", "["].forEach((key) => {
      expect(resolve({}, press(key, { metaKey: true })).handled).toBe(false);
    });
  });

  it("ignores Alt chords and unknown keys", () => {
    expect(
      resolve({}, press("k", { altKey: true, metaKey: true })).handled,
    ).toBe(false);
    expect(resolve({}, press("[", { altKey: true })).handled).toBe(false);
    expect(resolve({}, press("x")).handled).toBe(false);
    expect(resolve({}, press("Enter")).handled).toBe(false);
  });

  it.each([
    ["i", "go-inbox"],
    ["n", "go-needs-you"],
    ["p", "go-projects"],
    ["c", "go-composer"],
    ["s", "go-sessions"],
  ] as const)("jumps with G then %s, ahead of the page", (key, action) => {
    const first = resolve({}, press("g"));
    expect(first).toEqual({
      exclusive: true,
      handled: true,
      state: { goAt: 1000 },
    });
    expect(resolve(first.state, press(key, { at: 1400 }))).toEqual({
      action,
      exclusive: true,
      handled: true,
      state: {},
    });
  });

  it("keeps the page's single keys from firing while a G waits (G S never snoozes)", () => {
    const g = resolve({}, press("g"));
    expect(resolve(g.state, press("x", { at: 1100 }))).toEqual({
      exclusive: true,
      handled: true,
      state: {},
    });
    expect(resolve(g.state, press("s", { at: 1100 })).action).toBe(
      "go-sessions",
    );
  });

  it("keeps a pending G across a lone Shift", () => {
    expect(resolve({ goAt: 1000 }, press("Shift", { at: 1100 }))).toEqual({
      handled: false,
      state: { goAt: 1000 },
    });
  });

  it("drops a G that waited too long", () => {
    const late = resolve(
      { goAt: 1000 },
      press("n", { at: 1000 + GO_WINDOW_MS + 1 }),
    );
    expect(late.action).toBe("new-session");
    expect(late.exclusive).toBeUndefined();
  });

  it("clears a pending G when focus moves into a text field", () => {
    expect(
      resolve({ goAt: 1000 }, press("n", { at: 1100, inTextField: true })),
    ).toEqual({ handled: false, state: {} });
  });
});

describe("keyLabelOf", () => {
  it("prints Mod for the platform and other keys as they are", () => {
    expect(keyLabelOf("Mod", true)).toBe("⌘");
    expect(keyLabelOf("Mod", false)).toBe("Ctrl");
    expect(keyLabelOf("K", true)).toBe("K");
  });
});

describe("region navigation", () => {
  it("cycles in both directions when the browser delivers F6", () => {
    expect(resolve({}, press("F6", { inTextField: true })).action).toBe(
      "go-next-region",
    );
    expect(resolve({}, press("F6", { shiftKey: true })).action).toBe(
      "go-previous-region",
    );
  });

  it.each(["Escape", "Tab"])(
    "clears a pending G while letting %s through",
    (key) => {
      expect(resolve({ goAt: 0 }, press(key))).toEqual({
        handled: false,
        state: {},
      });
    },
  );
});
