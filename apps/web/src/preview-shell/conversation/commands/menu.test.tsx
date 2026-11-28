import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { COMMANDS, menuOf } from "./commands";
import { CommandMenu, optionIdOf } from "./menu";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const BOTH = { command: true, panel: true };

const markup = (line: string, active = 0) =>
  renderToStaticMarkup(
    <CommandMenu
      active={active}
      id="menu"
      items={menuOf(line, BOTH)}
      onPick={ignore}
    />,
  );

describe("CommandMenu", () => {
  it("lists each command with how to type it and what it does", () => {
    const html = markup("/");
    expect(html).toContain('role="listbox"');
    expect(html).toContain("/goal &lt;goal&gt;");
    expect(html).toContain("/new [task]");
    expect(html).toContain("Open the settings");
    expect(html.match(/role="option"/gu)?.length).toBe(COMMANDS.length);
  });

  it("marks the highlighted row selected", () => {
    const html = markup("/", 1);
    expect(html.match(/aria-selected="true"/gu)?.length).toBe(1);
    expect(html).toMatch(/aria-selected="true"[^>]*id="menu-goal"/u);
  });

  it("names a row by the menu id and the command", () => {
    const [first] = COMMANDS;
    if (first === undefined) throw new Error("No command.");
    expect(optionIdOf("menu", first)).toBe("menu-new");
  });
});
