import { describe, expect, it } from "vitest";

import { resolveKey } from "../frame";
import { inboxKeyOf } from "../inbox";
import {
  commandOf,
  COMMANDS,
  newSessionKeysOf,
  shortcutGroupsOf,
  unplacedCommandsOf,
} from "../topbar";

import { FRAME_KEYS } from "./keys";

const press = (key: string, at: number) => ({
  altKey: false,
  at,
  ctrlKey: false,
  inTextField: false,
  key,
  metaKey: false,
});

describe("the frame's key map", () => {
  it("binds every G jump the menus print", () => {
    [...COMMANDS]
      .filter(([, { keys }]) => keys[0] === "G" && keys.length === 2)
      .forEach(([id, { keys }]) => {
        const g = resolveKey({}, press("g", 0), FRAME_KEYS);
        const jump = resolveKey(g.state, press(keys[1] ?? "", 10), FRAME_KEYS);
        expect([id, jump.action]).toEqual([id, id]);
      });
  });

  it("takes G S before the Inbox sees the s", () => {
    const g = resolveKey({}, press("g", 0), FRAME_KEYS);
    expect(resolveKey(g.state, press("s", 10), FRAME_KEYS)).toMatchObject({
      action: "go-sessions",
      exclusive: true,
    });
  });

  it("binds Personal to G M, a key Firefox does not keep", () => {
    expect(commandOf("go-personal").keys).toEqual(["G", "M"]);
  });
});

describe("New Session's keys", () => {
  it("says N in a browser and Mod+N in the Desktop app", () => {
    expect(newSessionKeysOf(false)).toEqual(["N"]);
    expect(newSessionKeysOf(true)).toEqual(["Mod", "N"]);
  });
});

describe("the shortcut sheet", () => {
  it("places every command with keys in an area", () => {
    expect(unplacedCommandsOf(COMMANDS)).toEqual([]);
  });

  it("groups by area in order, with New Session as it works here", () => {
    const groups = shortcutGroupsOf(COMMANDS, ["N"]);
    expect(groups.map(({ area }) => area)).toEqual([
      "Navigate",
      "Sessions",
      "Composer",
      "Panes",
      "Inbox",
    ]);
    const sessions = groups.find(({ area }) => area === "Sessions")?.rows;
    expect(sessions?.find(({ id }) => id === "new-session")?.keys).toEqual([
      "N",
    ]);
  });

  it("prints the Inbox keys the Inbox answers", () => {
    const inbox = shortcutGroupsOf(COMMANDS, ["N"]).find(
      ({ area }) => area === "Inbox",
    );
    (inbox?.rows ?? []).forEach((row) => {
      const key = row.keys[0] ?? "";
      expect([
        row.id,
        inboxKeyOf({
          altKey: false,
          ctrlKey: false,
          key,
          metaKey: false,
          typing: false,
        }),
      ]).not.toEqual([row.id, undefined]);
    });
    expect(inbox?.rows).toHaveLength(6);
  });
});
