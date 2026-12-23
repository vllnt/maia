import { describe, expect, it } from "vitest";

import { launcherItemsOf, projectPickItemsOf } from "./items";
import { defaultPickOf, rankLauncher } from "./rank";
import { DATA, itemOf, ITEMS } from "./testing/launcher-fixture";

const W = { workspaceId: "home" } as const;

describe("launcherItemsOf", () => {
  it("lists Project pages, Sessions, Agents, Routines, pages and actions", () => {
    expect(
      ITEMS.map(({ id }) => id).filter(
        (id) => !id.startsWith("page:settings:"),
      ),
    ).toEqual([
      "project:pantry:home",
      "project:pantry:settings",
      "project:ledger:home",
      "project:ledger:settings",
      "session:trip",
      "session:sync",
      "session:store",
      "session:export",
      "session:scout-child",
      "agent:scout",
      "routine:nightly",
      "page:inbox",
      "page:agents",
      "page:routines",
      "action:new-session",
      "action:new-loose",
      "action:new-goal",
      "action:goals",
      "action:go-needs-you",
      "action:go-back",
      "action:go-forward",
      "action:new-agent",
      "action:new-routine",
      "action:workspace:studio",
      "action:settings",
      "action:toggle-rail",
      "action:toggle-panel",
      "action:toggle-bottom",
      "action:toggle-session",
      "action:open-in-editor",
      "action:toggle-maximize",
      "action:tool-browser",
      "action:tool-terminal",
      "action:tool-files",
      "action:tool-diff",
      "action:tool-pull-request",
      "action:tool-linked-pull-requests",
      "action:customise",
      "action:toggle-theme",
      "action:shortcuts",
      "action:about",
    ]);
  });

  it("names each item and opens its page", () => {
    expect(itemOf("project:ledger:settings")).toMatchObject({
      target: {
        kind: "go",
        route: { ...W, kind: "project", projectId: "ledger", view: "settings" },
      },
      title: "Ledger settings",
    });
    expect(itemOf("agent:scout")?.title).toBe("Chat with Scout");
    expect(itemOf("session:export")).toMatchObject({
      subtitle: "Ledger",
      target: {
        kind: "go",
        route: {
          ...W,
          kind: "session",
          projectId: "ledger",
          sessionId: "export",
        },
      },
    });
    expect(itemOf("session:scout-child")).toMatchObject({
      subtitle: "Scout",
      target: {
        kind: "go",
        route: {
          ...W,
          agentId: "scout",
          kind: "agent",
          sessionId: "scout-child",
        },
      },
    });
    expect(itemOf("routine:nightly")?.subtitle).toBe("Daily 02:00");
    expect(itemOf("action:goals")?.target).toEqual({
      kind: "go",
      route: { ...W, kind: "goals" },
    });
    expect(itemOf("action:new-goal")?.target).toEqual({
      command: "new-goal",
      kind: "command",
    });
  });

  it("offers the other Workspaces to switch to", () => {
    expect(itemOf("action:workspace:home")).toBeUndefined();
    expect(itemOf("action:workspace:studio")).toMatchObject({
      target: {
        kind: "go",
        route: { kind: "workspace", workspaceId: "studio" },
      },
      title: "Switch Workspace to Studio",
    });
  });

  it("prints the shortcut of an action", () => {
    expect(itemOf("action:new-session")?.shortcut).toEqual(["N"]);
    expect(itemOf("action:toggle-panel")?.shortcut).toEqual(["Mod", "\\"]);
  });

  it("lists pages and actions alone when the data has nothing else", () => {
    const bare = launcherItemsOf(
      { conversations: {}, picker: DATA.picker, projects: [], usage: [] },
      "home",
    );
    expect(new Set(bare.map(({ kind }) => kind))).toEqual(
      new Set(["action", "page"]),
    );
  });

  it("finds the Routines page first for “rout”, and a Settings section by its title or words", () => {
    expect(defaultPickOf(rankLauncher(ITEMS, "rout", []))).toBe(
      "page:routines",
    );
    expect(defaultPickOf(rankLauncher(ITEMS, "appear", []))).toBe(
      "page:settings:appearance",
    );
    expect(itemOf("page:settings:clis")?.target).toEqual({
      kind: "go",
      route: { kind: "settings", section: "clis" },
    });
  });
});

describe("projectPickItemsOf", () => {
  it("offers No Project first, then opens an empty Session in the picked Project", () => {
    expect(
      projectPickItemsOf(DATA, "home").map(({ target, title }) => [
        title,
        target,
      ]),
    ).toEqual([
      ["No Project", { kind: "go", route: { ...W, kind: "new-loose" } }],
      [
        "Pantry",
        {
          kind: "go",
          route: { ...W, kind: "new-session", projectId: "pantry" },
        },
      ],
      [
        "Ledger",
        {
          kind: "go",
          route: { ...W, kind: "new-session", projectId: "ledger" },
        },
      ],
    ]);
  });
});
