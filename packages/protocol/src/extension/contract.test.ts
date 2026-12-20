import { describe, expect, it } from "vitest";

import { extensionManifestSchema } from "./contract.js";

/** The Board's manifest, as `extensions/maia/board/extension.json` holds it. */
const board = {
  description:
    "A Workspace's board: its tasks in six lanes, read through board.task.list and changed through the board operations.",
  id: "maia.board",
  title: "Tasks",
  views: ["views/board.json"],
};

const accepted = (input: unknown) =>
  extensionManifestSchema.safeParse(input).success;

describe("an extension's manifest", () => {
  it("decodes the Board's manifest unchanged, and a nested view path", () => {
    expect(extensionManifestSchema.parse(board)).toEqual(board);
    const nested = { ...board, views: ["views/tasks/board.json", "a.json"] };
    expect(extensionManifestSchema.parse(nested)).toEqual(nested);
  });

  it("refuses any key it does not name", () => {
    expect(accepted({ ...board, entry: "index.js" })).toBe(false);
  });

  it("refuses an id other than <publisher>.<name>", () => {
    ["board", "maia.board.tasks", "maia/board", "maia.", ".board", ""].forEach(
      (id) => {
        expect(accepted({ ...board, id })).toBe(false);
      },
    );
  });

  it("refuses no views, and a view that is not a .json file in its folder or is the manifest", () => {
    [
      [],
      ["views/board"],
      ["views/board.ts"],
      ["../board.json"],
      ["/views/board.json"],
      ["extension.json"],
      ["Extension.json"],
    ].forEach((views) => {
      expect(accepted({ ...board, views })).toBe(false);
    });
  });

  it("refuses a missing or empty title or description", () => {
    const { description: _description, ...untitled } = board;
    expect(accepted(untitled)).toBe(false);
    expect(accepted({ ...board, title: "" })).toBe(false);
    expect(accepted({ ...board, description: "" })).toBe(false);
  });
});
