import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { HarnessCommands } from "../../chat-tools";

import { COMMANDS, type MenuItem, menuOf } from "./commands";
import { CommandMenu, optionIdOf } from "./menu";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const BOTH = { command: true, goal: true, panel: true };

const HARNESS: HarnessCommands = {
  entries: [
    {
      class: "mutating",
      name: "compact",
      summary: "Asks before it runs",
      takesArguments: true,
    },
    {
      class: "refused",
      name: "login",
      summary: "Sign in from Settings › CLIs and accounts.",
      takesArguments: false,
    },
  ],
  executor: "Claude Code",
};

const markup = (line: string, active = 0, harness?: HarnessCommands) =>
  renderToStaticMarkup(
    <CommandMenu
      active={active}
      {...(harness === undefined ? {} : { group: harness.executor })}
      id="menu"
      items={menuOf(line, BOTH, harness)}
      onPick={ignore}
    />,
  );

describe("CommandMenu", () => {
  it("lists each command with how to type it and what it does", () => {
    const html = markup("/");
    expect(html).toContain('role="listbox"');
    expect(html).toContain("/task &lt;title&gt;");
    expect(html).toContain("/goal [goal]");
    expect(html).toContain("/new [prompt]");
    expect(html).toContain("Open the settings");
    expect(html.match(/role="option"/gu)?.length).toBe(COMMANDS.length);
  });

  it("marks the highlighted row selected", () => {
    const html = markup("/", 1);
    expect(html.match(/aria-selected="true"/gu)?.length).toBe(1);
    expect(html).toMatch(/aria-selected="true"[^>]*id="menu-task"/u);
  });

  it("names a row by the menu id and the command", () => {
    const [first] = COMMANDS;
    if (first === undefined) throw new Error("No command.");
    const item: MenuItem = { kind: "app", spec: first };
    expect(optionIdOf("menu", item)).toBe("menu-new");
  });

  it("lists the executor's commands under its name, after Maia's", () => {
    const html = markup("/", 0, HARNESS);
    expect(html).toMatch(
      /role="group" aria-labelledby="menu-group"|aria-labelledby="menu-group" role="group"/u,
    );
    expect(html).toContain(">Claude Code<");
    expect(html.indexOf("Open the settings")).toBeLessThan(
      html.indexOf("/compact [text]"),
    );
    expect(html).toContain('id="menu-harness-compact"');
  });

  it("shows a refused command disabled, with what to do instead", () => {
    const html = markup("/lo", 0, HARNESS);
    expect(html).toMatch(/aria-disabled="true"[^>]*id="menu-harness-login"/u);
    expect(html).toContain("Sign in from Settings › CLIs and accounts.");
  });
});
