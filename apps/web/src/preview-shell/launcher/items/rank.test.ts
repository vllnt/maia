import { describe, expect, it } from "vitest";

import { type CommandId, COMMANDS, goIds, NATIVE_MENU_IDS } from "../../topbar";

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
import { DATA, ITEMS, knownItem, session } from "./testing/launcher-fixture";

const ids = (groups: ReturnType<typeof rankLauncher>) =>
  groups.map((group) => [group.id, group.items.map(({ id }) => id)]);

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
