import { describe, expect, it } from "vitest";

import type { FileNode } from "../..";

import { changedFoldersOf, firstFileOf, toggledIn, treeRowsOf } from "./tree";

const TREE: readonly FileNode[] = [
  {
    children: [
      {
        children: [
          { name: "a.ts", path: "src/lib/a.ts" },
          { change: "modified", name: "b.ts", path: "src/lib/b.ts" },
        ],
        name: "lib",
        path: "src/lib",
      },
      { name: "main.ts", path: "src/main.ts" },
    ],
    name: "src",
    path: "src",
  },
  { name: "README.md", path: "README.md" },
];

const pathsOf = (expanded: readonly string[]) =>
  treeRowsOf(TREE, new Set(expanded)).map(
    ({ depth, node }) => `${String(depth)}:${node.path}`,
  );

describe("treeRowsOf", () => {
  it("shows the top level while every folder is folded", () => {
    expect(pathsOf([])).toEqual(["0:src", "0:README.md"]);
  });

  it("shows an expanded folder's entries one level deeper", () => {
    expect(pathsOf(["src"])).toEqual([
      "0:src",
      "1:src/lib",
      "1:src/main.ts",
      "0:README.md",
    ]);
    expect(pathsOf(["src", "src/lib"])).toContain("2:src/lib/b.ts");
  });

  it("hides the entries of a folder inside a folded one", () => {
    expect(pathsOf(["src/lib"])).toEqual(["0:src", "0:README.md"]);
  });

  it("marks an expanded folder", () => {
    const [source] = treeRowsOf(TREE, new Set(["src"]));
    expect(source?.expanded).toBe(true);
  });
});

describe("changedFoldersOf and firstFileOf", () => {
  it("opens every folder that leads to a change", () => {
    expect(changedFoldersOf(TREE)).toEqual(["src", "src/lib"]);
  });

  it("previews the first changed file, else the first file", () => {
    expect(firstFileOf(TREE)).toBe("src/lib/b.ts");
    expect(firstFileOf([{ name: "x.md", path: "x.md" }])).toBe("x.md");
    expect(firstFileOf([])).toBeUndefined();
  });
});

describe("toggledIn", () => {
  it("adds a missing folder and removes a present one", () => {
    expect([...toggledIn(new Set(["a"]), "b")]).toEqual(["a", "b"]);
    expect([...toggledIn(new Set(["a", "b"]), "a")]).toEqual(["b"]);
  });
});
