import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import board from "@maiaos/extensions/maia/board/extension.json";
import boardView from "@maiaos/extensions/maia/board/views/board.json";
import { describe, expect, it } from "vitest";

import { readSpec } from "../spec";

import {
  activeExtensions,
  BOARD_EXTENSION,
  boardLanesOf,
  DISABLED_EXTENSIONS,
  extensionOf,
  pageLanesOf,
  SHELL_EXTENSIONS,
  type ShellExtension,
} from "./registry";

const EXTENSIONS = resolve(import.meta.dirname, "../../../../extensions");

/** The folders under `extensions/<publisher>/`, as `<publisher>.<name>` ids. */
const foldersOnDisk = () =>
  readdirSync(EXTENSIONS, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !["coverage", "node_modules"].includes(entry.name),
    )
    .flatMap((publisher) =>
      readdirSync(resolve(EXTENSIONS, publisher.name), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${publisher.name}.${entry.name}`),
    )
    .toSorted();

describe("the shell's extension registry", () => {
  it("lists exactly the extension folders the repository holds", () => {
    expect(SHELL_EXTENSIONS.map(({ id }) => id).toSorted()).toEqual(
      foldersOnDisk(),
    );
  });

  it("holds views the spec reader accepts whole", () => {
    const refused = SHELL_EXTENSIONS.flatMap(({ id, views }) =>
      Object.entries(views).flatMap(([path, view]) => {
        const read = readSpec(view);
        return read._tag === "Read" ? [] : [`${id} ${path}: ${read.reason}`];
      }),
    );
    expect(refused).toEqual([]);
  });

  it("keeps every extension active unless the disabled list names it", () => {
    const notes: ShellExtension = {
      id: "maia.notes",
      title: "Notes",
      views: {},
    };
    const registry = [...SHELL_EXTENSIONS, notes];
    const registered = SHELL_EXTENSIONS.map(({ id }) => id);
    const others = registered.filter((id) => id !== BOARD_EXTENSION);
    const idsWithout = (disabled: readonly string[]) =>
      activeExtensions(registry, disabled).map(({ id }) => id);
    expect(registered).toContain(BOARD_EXTENSION);
    expect(DISABLED_EXTENSIONS).toEqual([]);
    expect(idsWithout([])).toEqual([...registered, "maia.notes"]);
    expect(idsWithout([BOARD_EXTENSION])).toEqual([...others, "maia.notes"]);
    expect(idsWithout(["maia.notes"])).toEqual(registered);
    expect(idsWithout([...registered, "maia.notes"])).toEqual([]);
  });
});

const SIX = [
  "triage",
  "backlog",
  "in-progress",
  "in-review",
  "done",
  "cancelled",
];

/** The Board's view with `lanes` and no other lane, in that order. */
const viewWith = (lanes: readonly string[]) => {
  const keys = lanes.map((lane) => `lane-${lane}`);
  return {
    ...boardView,
    elements: {
      ...Object.fromEntries(
        Object.entries(boardView.elements).filter(([key]) =>
          keys.includes(key),
        ),
      ),
      board: { ...boardView.elements.board, children: keys },
    },
  };
};

describe("the Tasks page's lanes, from the Board's declaration", () => {
  it("are the lanes of the view the manifest declares, in its order", () => {
    expect(boardLanesOf(SHELL_EXTENSIONS)).toEqual(SIX);
    expect(
      boardLanesOf([
        extensionOf(board, {
          "views/board.json": viewWith(["done", "triage"]),
        }),
      ]),
    ).toEqual(["done", "triage"]);
  });

  it("follow the declaration when it renames the view", () => {
    expect(
      boardLanesOf([
        extensionOf(
          { ...board, views: ["views/tasks.json"] },
          { "views/tasks.json": boardView },
        ),
      ]),
    ).toEqual(SIX);
  });

  it("are none when the view is not declared, is missing, is refused or its extension is off", () => {
    const files = { "views/board.json": boardView };
    expect(
      boardLanesOf([extensionOf({ ...board, views: [] }, files)]),
    ).toBeUndefined();
    expect(
      boardLanesOf([
        extensionOf({ ...board, views: ["views/tasks.json"] }, files),
      ]),
    ).toBeUndefined();
    expect(
      boardLanesOf([
        extensionOf(board, {
          "views/board.json": { ...boardView, slot: "nowhere" },
        }),
      ]),
    ).toBeUndefined();
    expect(
      boardLanesOf(activeExtensions(SHELL_EXTENSIONS, [BOARD_EXTENSION])),
    ).toBeUndefined();
  });

  it("are none for a Tasks board the reader accepts in a page section rather than as the page", () => {
    const section = { ...boardView, slot: "page.section" };
    expect(readSpec(section)._tag).toBe("Read");
    expect(
      boardLanesOf([extensionOf(board, { "views/board.json": section })]),
    ).toBeUndefined();
  });
});

describe("a page view's lanes", () => {
  it("are none unless the view's root is a Tasks board", () => {
    const read = readSpec(boardView);
    if (read._tag !== "Read") throw new Error(read.reason);
    expect(pageLanesOf(read.spec)).toEqual(SIX);
    expect(pageLanesOf({ ...read.spec, root: "lane-done" })).toBeUndefined();
  });

  it("skip a child that is not a lane", () => {
    const read = readSpec(boardView);
    if (read._tag !== "Read") throw new Error(read.reason);
    const { board: root, ...lanes } = read.spec.elements;
    if (root?.type !== "TaskBoard")
      throw new Error("The Board's view has no Tasks board root.");
    expect(
      pageLanesOf({
        ...read.spec,
        elements: {
          ...lanes,
          board: { ...root, children: ["lane-done", "board"] },
        },
      }),
    ).toEqual(["done"]);
  });
});
