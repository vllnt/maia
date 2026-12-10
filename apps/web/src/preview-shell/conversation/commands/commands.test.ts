import { describe, expect, it } from "vitest";

import type { HarnessCommands, HarnessEntry } from "../../chat-tools";

import {
  type CommandName,
  COMMANDS,
  heldHintOf,
  hintOf,
  menuIntentOf,
  type MenuItem,
  menuOf,
  menuStepOf,
  type Outcome,
  parseCommand,
  pickOf,
  type Reach,
  resolveCommand,
  rowOf,
  stepOf,
  usageOf,
} from "./commands";

const BOTH: Reach = { command: true, goal: true, panel: true };
const COMMAND_ONLY: Reach = { command: true, goal: true, panel: false };
const NO_GOAL: Reach = { command: true, goal: false, panel: true };
const PANEL_ONLY: Reach = { command: false, goal: false, panel: true };
const NEITHER: Reach = { command: false, goal: false, panel: false };

const spec = (name: CommandName) => {
  const found = COMMANDS.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`No command ${name}.`);
  return found;
};

/** Maia's own command as a menu row. */
const app = (name: CommandName): MenuItem => ({
  kind: "app",
  spec: spec(name),
});

const nameOf = (item: MenuItem) =>
  item.kind === "app" ? item.spec.name : item.entry.name;

const namesOf = (line: string, reach: Reach, harness?: HarnessCommands) =>
  menuOf(line, reach, harness).map(nameOf);

describe("COMMANDS", () => {
  it("lists each command once, with a summary", () => {
    expect(new Set(COMMANDS.map(({ name }) => name)).size).toBe(
      COMMANDS.length,
    );
    expect(COMMANDS.every(({ summary }) => summary !== "")).toBe(true);
  });

  it("gives a command with no text a tab to open and nothing to run", () => {
    const bare = COMMANDS.filter(({ args }) => args === "none");
    expect(bare.length).toBeGreaterThan(0);
    expect(bare.every(({ acts, opens }) => !acts && opens !== undefined)).toBe(
      true,
    );
  });

  it("names the text a command needs", () => {
    expect(
      COMMANDS.filter(({ args }) => args !== "none").every(
        ({ argsHint }) => argsHint !== "",
      ),
    ).toBe(true);
  });
});

describe("menuOf", () => {
  it.each([
    ["/", ["new", "task", "goal", "agent", "routine", "sessions", "settings"]],
    ["/s", ["sessions", "settings"]],
    ["/se", ["sessions", "settings"]],
    ["/set", ["settings"]],
    ["/GO", ["goal"]],
    ["/TA", ["task"]],
    ["/x", []],
    ["hello", []],
    ["/goal fix", []],
    [" /new", []],
    ["", []],
  ])("lists the commands for %j", (line, expected) => {
    expect(namesOf(line, BOTH)).toEqual(expected);
  });

  it("lists only the commands the conversation can reach", () => {
    expect(namesOf("/", COMMAND_ONLY)).toEqual([
      "new",
      "task",
      "goal",
      "agent",
      "routine",
    ]);
    expect(namesOf("/", NO_GOAL)).toEqual([
      "new",
      "task",
      "agent",
      "routine",
      "sessions",
      "settings",
    ]);
    expect(namesOf("/", PANEL_ONLY)).toEqual([
      "agent",
      "routine",
      "sessions",
      "settings",
    ]);
    expect(namesOf("/", NEITHER)).toEqual([]);
  });
});

describe("parseCommand", () => {
  it("reads the name and the text after it", () => {
    expect(parseCommand("/goal fix the login")).toEqual({
      args: "fix the login",
      spec: spec("goal"),
    });
    expect(parseCommand("/NEW")?.spec.name).toBe("new");
    expect(parseCommand("/goal   ")?.args).toBe("");
    expect(parseCommand("/goal one\ntwo")?.args).toBe("one\ntwo");
  });

  it.each(["hello /goal", "/goalfix", "/unknown", "/etc/hosts", "/", ""])(
    "reads %j as plain text",
    (line) => {
      expect(parseCommand(line)).toBeUndefined();
    },
  );
});

describe("resolveCommand", () => {
  const command = (name: CommandName, arguments_: string): Outcome => ({
    args: arguments_,
    kind: "command",
    name,
  });
  const text: Outcome = { kind: "text" };
  const home: Outcome = { kind: "panel", tab: "home" };
  const automation: Outcome = { kind: "panel", tab: "automation" };

  it.each([
    ["hello", BOTH, text],
    ["/new", BOTH, command("new", "")],
    ["/new fix the login", BOTH, command("new", "fix the login")],
    ["/task ship v1", BOTH, command("task", "ship v1")],
    ["/goal ship v1", BOTH, command("goal", "ship v1")],
    ["/goal", BOTH, command("goal", "")],
    ["/agent", BOTH, automation],
    ["/agent Reviewer", BOTH, command("agent", "Reviewer")],
    ["/routine", BOTH, automation],
    ["/routine Nightly", BOTH, command("routine", "Nightly")],
    ["/sessions", BOTH, home],
    ["/settings", BOTH, { kind: "panel", tab: "settings" }],
    ["/settings now", BOTH, { kind: "panel", tab: "settings" }],
  ] as const)("resolves %j", (line, reach, expected) => {
    expect(resolveCommand(line, reach)).toEqual(expected);
  });

  it.each(["/task", "/task   "])("asks %j for the task title", (line) => {
    expect(resolveCommand(line, BOTH)).toEqual({
      kind: "needs-args",
      spec: spec("task"),
    });
  });

  it("leaves /goal to the executor where no Session's goal is in reach", () => {
    expect(resolveCommand("/goal ship v1", NO_GOAL)).toEqual(text);
    expect(resolveCommand("/task ship v1", NO_GOAL)).toEqual(
      command("task", "ship v1"),
    );
  });

  it("falls back when only one way is available", () => {
    expect(resolveCommand("/agent Reviewer", PANEL_ONLY)).toEqual(automation);
    expect(resolveCommand("/agent", COMMAND_ONLY)).toEqual(
      command("agent", ""),
    );
  });

  it("sends a command the conversation cannot reach as text", () => {
    expect(resolveCommand("/settings", COMMAND_ONLY)).toEqual(text);
    expect(resolveCommand("/goal x", PANEL_ONLY)).toEqual(text);
    expect(resolveCommand("/new", NEITHER)).toEqual(text);
  });
});

describe("pickOf", () => {
  it("runs a command that takes no text", () => {
    expect(pickOf(app("settings"))).toEqual({
      kind: "run",
      text: "/settings",
    });
  });

  it("completes the line for a command that takes text", () => {
    expect(pickOf(app("goal"))).toEqual({ draft: "/goal ", kind: "complete" });
    expect(pickOf(app("new"))).toEqual({ draft: "/new ", kind: "complete" });
  });
});

describe("usageOf and hintOf", () => {
  it("writes each command as the person types it", () => {
    expect(usageOf(app("task"))).toBe("/task <title>");
    expect(usageOf(app("goal"))).toBe("/goal [goal]");
    expect(usageOf(app("new"))).toBe("/new [prompt]");
    expect(usageOf(app("settings"))).toBe("/settings");
  });

  it("tells what a command still needs", () => {
    expect(hintOf(spec("task"))).toBe("Add the title after /task");
  });
});

const press = (key: string, extra: { shiftKey?: boolean } = {}) => ({
  isComposing: false,
  key,
  shiftKey: false,
  ...extra,
});

describe("menuIntentOf", () => {
  it.each([
    ["ArrowDown", "next"],
    ["ArrowUp", "previous"],
    ["Escape", "dismiss"],
    ["Enter", "pick"],
    ["Tab", "pick"],
    ["a", undefined],
    ["Backspace", undefined],
  ])("reads %s as %s", (key, expected) => {
    expect(menuIntentOf(press(key))).toBe(expected);
  });

  it("leaves Shift+Enter and Shift+Tab to the field", () => {
    expect(menuIntentOf(press("Enter", { shiftKey: true }))).toBeUndefined();
    expect(menuIntentOf(press("Tab", { shiftKey: true }))).toBeUndefined();
  });

  it("leaves every key to an input method that is composing", () => {
    expect(
      menuIntentOf({ isComposing: true, key: "Enter", shiftKey: false }),
    ).toBeUndefined();
  });
});

describe("stepOf", () => {
  it("wraps at both ends", () => {
    expect(stepOf(0, "next", 3)).toBe(1);
    expect(stepOf(2, "next", 3)).toBe(0);
    expect(stepOf(0, "previous", 3)).toBe(2);
    expect(stepOf(2, "previous", 3)).toBe(1);
  });

  it("stays on the first row of an empty list", () => {
    expect(stepOf(0, "next", 0)).toBe(0);
  });
});

describe("rowOf", () => {
  it.each([
    [0, 3, 0],
    [2, 3, 2],
    [5, 3, 2],
    [4, 0, 0],
  ])("keeps row %i inside a list of %i as %i", (active, count, expected) => {
    expect(rowOf(active, count)).toBe(expected);
  });
});

describe("menuStepOf", () => {
  const items = COMMANDS.slice(0, 3).map((found): MenuItem => ({
    kind: "app",
    spec: found,
  }));

  it.each([
    ["ArrowDown", 0, { kind: "move", row: 1 }],
    ["ArrowUp", 0, { kind: "move", row: 2 }],
    ["Escape", 1, { kind: "dismiss" }],
  ])("reads %s on row %i as %j", (key, row, expected) => {
    expect(menuStepOf(press(key), items, row)).toEqual(expected);
  });

  it("picks the highlighted row on Enter and on Tab", () => {
    expect(menuStepOf(press("Enter"), items, 1)).toEqual({
      item: items[1],
      kind: "pick",
    });
    expect(menuStepOf(press("Tab"), items, 2)).toEqual({
      item: items[2],
      kind: "pick",
    });
  });

  it.each(["Enter", "ArrowDown", "Escape"])(
    "leaves %s to the field when the menu is empty",
    (key) => {
      expect(menuStepOf(press(key), [], 0)).toBeUndefined();
    },
  );

  it("leaves other keys to the field", () => {
    expect(menuStepOf(press("a"), items, 0)).toBeUndefined();
    expect(
      menuStepOf(press("Enter", { shiftKey: true }), items, 0),
    ).toBeUndefined();
  });
});

const entry = (
  name: string,
  fields: Partial<HarnessEntry> = {},
): HarnessEntry => ({
  class: "mutating",
  name,
  summary: "Asks before it runs",
  takesArguments: true,
  ...fields,
});

const COMPACT = entry("compact");
const REVIEW = entry("review", { class: "read-only" });
const CLEAR = entry("clear", { class: "read-only", takesArguments: false });
const LOGIN = entry("login", {
  class: "refused",
  summary: "Sign in from Settings › CLIs and accounts.",
  takesArguments: false,
});
/** A repository's own command, which the Node lists as one that reads. */
const DEPLOY = entry("deploy-docs", { class: "read-only" });
/** The executor's own `/goal`, which Maia's `/goal` hides. */
const EXECUTOR_GOAL = entry("goal");

const HARNESS: HarnessCommands = {
  entries: [COMPACT, EXECUTOR_GOAL, REVIEW, CLEAR, LOGIN, DEPLOY],
  executor: "Claude Code",
};

describe("the executor's commands in the menu", () => {
  it("lists Maia's own first, then the executor's, with /goal once", () => {
    const names = namesOf("/", BOTH, HARNESS);
    expect(names).toEqual([
      ...COMMANDS.map(({ name }) => name),
      "compact",
      "review",
      "clear",
      "login",
      "deploy-docs",
    ]);
    expect(names.filter((name) => name === "goal")).toHaveLength(1);
    expect(
      menuOf("/goal", BOTH, HARNESS).find(({ kind }) => kind === "harness"),
    ).toBeUndefined();
  });

  it("filters by the start of a name with digits and hyphens", () => {
    expect(namesOf("/rev", BOTH, HARNESS)).toEqual(["review"]);
    expect(namesOf("/c", BOTH, HARNESS)).toEqual(["compact", "clear"]);
    expect(namesOf("/compact now", BOTH, HARNESS)).toEqual([]);
  });

  it("lists the executor's commands where Maia's are out of reach", () => {
    expect(namesOf("/co", NEITHER, HARNESS)).toEqual(["compact"]);
  });

  it("lists the executor's /goal where Maia cannot add a goal, as Send runs it", () => {
    expect(menuOf("/go", PANEL_ONLY, HARNESS)).toMatchObject([
      { entry: { name: "goal" }, kind: "harness" },
    ]);
    expect(resolveCommand("/goal ship it", PANEL_ONLY, HARNESS)).toMatchObject({
      entry: { name: "goal" },
      kind: "harness",
    });
  });

  it("completes a command that takes text, runs one that runs alone, and never picks a refused one", () => {
    expect(pickOf({ entry: COMPACT, kind: "harness" })).toEqual({
      draft: "/compact ",
      kind: "complete",
    });
    expect(pickOf({ entry: CLEAR, kind: "harness" })).toEqual({
      kind: "run",
      text: "/clear",
    });
    expect(pickOf({ entry: LOGIN, kind: "harness" })).toBeUndefined();
  });

  it("writes how to type each one", () => {
    expect(usageOf({ entry: COMPACT, kind: "harness" })).toBe(
      "/compact [text]",
    );
    expect(usageOf({ entry: CLEAR, kind: "harness" })).toBe("/clear");
    expect(usageOf({ entry: LOGIN, kind: "harness" })).toBe("/login");
  });
});

describe("resolveCommand with the executor's commands", () => {
  it("sends a runnable command, typed or picked, to its preview with its text", () => {
    expect(resolveCommand("/compact", BOTH, HARNESS)).toEqual({
      entry: COMPACT,
      kind: "harness",
    });
    expect(resolveCommand("/compact keep the tests", BOTH, HARNESS)).toEqual({
      args: "keep the tests",
      entry: COMPACT,
      kind: "harness",
    });
    expect(resolveCommand("  /Review  ", NEITHER, HARNESS)).toEqual({
      entry: REVIEW,
      kind: "harness",
    });
  });

  it("holds a refused command with its words", () => {
    const outcome = resolveCommand("/login", BOTH, HARNESS);
    expect(outcome).toEqual({ entry: LOGIN, kind: "refused" });
    expect(heldHintOf(outcome)).toBe(
      "Sign in from Settings › CLIs and accounts.",
    );
  });

  it("holds a command that runs alone when text follows it", () => {
    const outcome = resolveCommand("/clear everything", BOTH, HARNESS);
    expect(outcome).toEqual({ entry: CLEAR, kind: "alone" });
    expect(heldHintOf(outcome)).toBe(
      "Send /clear alone, with no text after it.",
    );
    expect(resolveCommand("/clear", BOTH, HARNESS)).toEqual({
      entry: CLEAR,
      kind: "harness",
    });
  });

  it("sends plain text and an unknown name as text", () => {
    const text: Outcome = { kind: "text" };
    expect(resolveCommand("/unknown", BOTH, HARNESS)).toEqual(text);
    expect(resolveCommand("compact", BOTH, HARNESS)).toEqual(text);
    expect(heldHintOf(text)).toBeUndefined();
  });

  it("keeps Maia's /goal over the executor's", () => {
    expect(resolveCommand("/goal ship it", BOTH, HARNESS)).toEqual({
      args: "ship it",
      kind: "command",
      name: "goal",
    });
  });
});
