import { describe, expect, it } from "vitest";

import { type CommandId, COMMANDS, goIds, NATIVE_MENU_IDS } from "../topbar";

import { launcherItemsOf, projectPickItemsOf } from "./items";
import {
  defaultPickOf,
  FRONT_DOOR_ID,
  GROUP_LIMIT,
  pushRecent,
  rankLauncher,
  RECENT_LIMIT,
  scoreItem,
} from "./rank";

import type { PreviewData, SessionRow } from "..";

const session = (id: string, title: string): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status: "idle",
  statusLine: "Ready for your next message",
  title,
  when: "1m ago",
});

const DATA: PreviewData = {
  agents: [
    {
      id: "scout",
      name: "Scout",
      scope: { kind: "workspace", projectIds: [] },
    },
  ],
  agentSessions: { scout: [session("scout-child", "Look for regressions")] },
  conversations: {},
  looseSessions: [session("trip", "Plan the trip")],
  picker: { effort: "High", model: "Model" },
  projects: [
    {
      avatar: { initial: "P", tone: 1 },
      id: "pantry",
      name: "Pantry",
      sessions: [
        session("sync", "Fix the sync retry"),
        session("store", "Write the store text"),
      ],
      unread: 0,
    },
    {
      avatar: { initial: "L", tone: 2 },
      id: "ledger",
      name: "Ledger",
      sessions: [session("export", "Export to spreadsheet")],
      unread: 0,
    },
  ],
  routines: [
    {
      id: "nightly",
      name: "Nightly triage",
      projectId: "ledger",
      schedule: { kind: "cron", summary: "Daily 02:00" },
      state: "active",
    },
  ],
  usage: [],
  workspaceId: "home",
  workspaces: [
    { id: "home", name: "Home" },
    { id: "studio", name: "Studio" },
  ],
};

const W = { workspaceId: "home" } as const;
const ITEMS = launcherItemsOf(DATA, "home");
const ids = (groups: ReturnType<typeof rankLauncher>) =>
  groups.map((group) => [group.id, group.items.map(({ id }) => id)]);
const itemOf = (id: string) => ITEMS.find((candidate) => candidate.id === id);

/** An item the fixture must hold. */
const knownItem = (id: string) => {
  const found = itemOf(id);
  if (found === undefined) throw new Error(`The fixture has no ${id}.`);
  return found;
};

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

describe("scoreItem", () => {
  const pantry = knownItem("project:pantry:home");
  const sync = knownItem("session:sync");

  it("ranks a prefix over a word start over a substring", () => {
    expect(scoreItem("pan", pantry)).toBe(100);
    expect(scoreItem("sync", sync)).toBe(60);
    expect(scoreItem("ync", sync)).toBe(30);
  });

  it("finds an item by its subtitle or keywords", () => {
    expect(scoreItem("pantry", sync)).toBe(15);
    expect(scoreItem("ready", sync)).toBe(15);
  });

  it("finds letters in order from a word start as the weakest match", () => {
    expect(scoreItem("fsr", sync)).toBe(5);
    expect(scoreItem("srt", sync)).toBe(5);
    expect(scoreItem("ixs", sync)).toBe(0);
  });

  it("needs every word to match", () => {
    expect(scoreItem("fix retry", sync)).toBe(160);
    expect(scoreItem("fix zebra", sync)).toBe(0);
  });

  it("ignores case and extra spaces", () => {
    expect(scoreItem("  PAN  ", pantry)).toBe(100);
  });
});

describe("rankLauncher", () => {
  it("leads with New Session, then every group in a fixed order", () => {
    expect(rankLauncher(ITEMS, "", []).map(({ id }) => id)).toEqual([
      "start",
      "project",
      "session",
      "agent",
      "routine",
      "page",
      "action",
    ]);
  });

  it("puts recent picks first, newest first, and out of their groups", () => {
    const groups = rankLauncher(ITEMS, "", [
      "session:export",
      "project:pantry:home",
    ]);
    expect(ids(groups)[1]).toEqual([
      "recent",
      ["session:export", "project:pantry:home"],
    ]);
    expect(ids(groups)[2]?.[1]).not.toContain("project:pantry:home");
  });

  it("shows a bounded recent list and skips unknown ids", () => {
    const [start, recent] = rankLauncher(ITEMS, "", [
      "gone",
      ...ITEMS.map(({ id }) => id),
    ]);
    expect(start?.items.map(({ id }) => id)).toEqual([FRONT_DOOR_ID]);
    expect(recent?.items).toHaveLength(RECENT_LIMIT);
    expect(recent?.items.map(({ id }) => id)).not.toContain(FRONT_DOOR_ID);
  });

  it("keeps matches, best first, in the fixed group order", () => {
    expect(ids(rankLauncher(ITEMS, "ledger set", []))).toEqual([
      ["project", ["project:ledger:settings"]],
      // "Ledger" is its subtitle; s-e-t appears in order in "spreadsheet".
      ["session", ["session:export"]],
    ]);
    expect(ids(rankLauncher(ITEMS, "task", []))).toEqual([
      // "Tasks" starts with the query, so it leads "New task".
      ["action", ["action:goals", "action:new-goal"]],
    ]);
  });

  it("breaks a tie with the more recent pick", () => {
    const plain = rankLauncher(ITEMS, "chat", []);
    expect(plain[0]?.items[0]?.id).toBe("agent:scout");
    // The recent pick wins the tie, so it leads as the best match.
    const [best] = rankLauncher(ITEMS, "e", ["session:export"]);
    expect(best?.items[0]?.id).toBe("session:export");
  });

  it("has no recent group while searching", () => {
    expect(
      rankLauncher(ITEMS, "pantry", ["project:pantry:home"]).map(
        ({ id }) => id,
      ),
    ).toEqual(["project", "session"]);
  });

  it("returns nothing when nothing matches", () => {
    expect(rankLauncher(ITEMS, "zebra", [])).toEqual([]);
  });

  it("caps a group's rows", () => {
    const many = Array.from({ length: GROUP_LIMIT + 3 }, (_, index) => ({
      ...knownItem("project:pantry:home"),
      id: `project:${index}`,
    }));
    expect(rankLauncher(many, "go", [])[0]?.items).toHaveLength(GROUP_LIMIT);
  });
});

describe("pushRecent", () => {
  it("puts a pick first without repeating it", () => {
    expect(pushRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(pushRecent([], "a")).toEqual(["a"]);
  });

  it("keeps the list bounded", () => {
    expect(pushRecent(["a", "b", "c"], "d", 3)).toEqual(["d", "a", "b"]);
  });
});

describe("defaultPickOf", () => {
  it("selects New Session when the launcher opens empty", () => {
    expect(
      defaultPickOf(rankLauncher(ITEMS, "", ["agent:scout", FRONT_DOOR_ID])),
    ).toBe(FRONT_DOOR_ID);
  });

  it("selects the first row of a search and of the Project step", () => {
    expect(defaultPickOf(rankLauncher(ITEMS, "ledger", []))).toBe(
      "project:ledger:home",
    );
    expect(
      defaultPickOf(rankLauncher(projectPickItemsOf(DATA, "home"), "", [])),
    ).toBe("pick:no-project");
    expect(defaultPickOf([])).toBeUndefined();
  });

  it("selects the best match of a search, even below a weaker group", () => {
    const items = launcherItemsOf(
      { ...DATA, looseSessions: [session("net", "Retry on slow networks")] },
      "home",
    );
    const groups = rankLauncher(items, "new s", []);
    expect(groups[0]).toMatchObject({
      id: "best",
      items: [{ id: FRONT_DOOR_ID }],
      label: "Best match",
    });
    const rows = groups.flatMap((group) => group.items).map(({ id }) => id);
    expect(rows.slice(0, 2)).toEqual([FRONT_DOOR_ID, "session:net"]);
    expect(defaultPickOf(groups)).toBe(FRONT_DOOR_ID);
  });
});

/**
 * The app draws no menu bar: the launcher runs what its menus did, and a
 * shell's native menus list the same table.
 */
describe("the launcher and the command table", () => {
  const items = launcherItemsOf(DATA, "maia-labs");
  const answered = new Set(items.flatMap(({ command }) => command ?? []));

  /** Commands without a shortcut that a person runs from elsewhere in the app, not the launcher. */
  const ELSEWHERE: ReadonlyMap<CommandId, string> = new Map([
    ["sign-out", "the avatar menu"],
    ["tab-automation", "the right panel's tabs"],
    ["tab-home", "the right panel's tabs"],
    ["tab-settings", "the right panel's tabs"],
  ]);

  it("runs every create, Settings, About and shortcut-sheet action the in-app menus offered", () => {
    const menuActions: readonly CommandId[] = [
      "new-session",
      "new-loose-session",
      "new-goal",
      "new-agent",
      "new-routine",
      "settings",
      "about",
      "shortcuts",
    ];
    expect(menuActions.filter((id) => !answered.has(id))).toEqual([]);
  });

  /** Native menu rows a person reaches without a launcher row. */
  const NOT_A_ROW: ReadonlyMap<CommandId, string> = new Map([
    ["go-composer", "a focus move, which the closing launcher undoes"],
    ["go-next-region", "a focus move, which the closing launcher undoes"],
    ["go-personal", "the Workspace switcher and its rows"],
    ["go-previous-region", "a focus move, which the closing launcher undoes"],
    ["go-projects", "a focus move, which the closing launcher undoes"],
    ["go-sessions", "a focus move, which the closing launcher undoes"],
    ["launcher", "the launcher itself"],
  ]);

  it("runs every command a shell's native menus list, as the in-app menus did", () => {
    const native = [...Object.values(NATIVE_MENU_IDS).flat(), ...goIds()];
    expect(
      native.filter((id) => !answered.has(id) && !NOT_A_ROW.has(id)),
    ).toEqual([]);
  });

  it("reaches every command without a shortcut, or one place names it", () => {
    const keyless = [...COMMANDS].flatMap(([id, { keys }]) =>
      keys.length === 0 ? [id] : [],
    );
    expect(
      keyless.filter((id) => !answered.has(id) && !ELSEWHERE.has(id)),
    ).toEqual([]);
    expect([...ELSEWHERE.keys()].filter((id) => answered.has(id))).toEqual([]);
  });

  it("names and keys each command row as the table does", () => {
    items.forEach(({ command, shortcut, title }) => {
      if (command === undefined) return;
      expect({ keys: shortcut, label: title }).toEqual(COMMANDS.get(command));
    });
  });

  it("runs the command itself unless the row says what it does instead", () => {
    const byCommand = new Map(items.map((item) => [item.command, item]));
    expect(byCommand.get("about")?.target).toEqual({
      command: "about",
      kind: "command",
    });
    expect(byCommand.get("new-session")?.target).toEqual({
      kind: "pick-project",
    });
  });
});
