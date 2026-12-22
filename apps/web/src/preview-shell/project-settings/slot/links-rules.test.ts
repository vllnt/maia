import { describe, expect, it } from "vitest";

import type { LinkTag } from "../model";

import {
  folderProblemOf,
  foldersByMachine,
  isRepoLinked,
  machineLabelOf,
  reposOf,
} from "./links-rules";

const holder = (node: string) => ({
  linkId: `link_${node}`,
  node,
  revision: "1",
});
const tags: readonly LinkTag[] = [
  {
    holders: [holder("local"), holder("remote:b")],
    host: "github.com",
    key: "repo:github.com/example-org/app",
    kind: "repo",
    repository: "example-org/app",
  },
  {
    holder: holder("remote:b"),
    key: "folder:remote:b:/srv/b",
    kind: "folder",
    path: "/srv/b",
  },
  {
    holder: holder("local"),
    key: "folder:local:/srv/a",
    kind: "folder",
    label: "Assets",
    path: "/srv/a",
  },
];
const machines = [
  { key: "local", label: "This machine" },
  { key: "remote:b", label: "node-b" },
  { key: "remote:c", label: "node-c" },
];

describe("Links rules", () => {
  it("groups folders by machine in the order the machines answered, skipping empty ones", () => {
    expect(
      foldersByMachine(tags, machines).map(({ folders, machine }) => [
        machine.label,
        folders.map(({ path }) => path),
      ]),
    ).toEqual([
      ["This machine", ["/srv/a"]],
      ["node-b", ["/srv/b"]],
    ]);
    expect(reposOf(tags)).toHaveLength(1);
  });

  it("finds a linked repository whatever its case, and names a machine by its key", () => {
    expect(isRepoLinked(tags, "GitHub.com", "Example-Org/App")).toBe(true);
    expect(isRepoLinked(tags, "github.com", "example-org/other")).toBe(false);
    expect(machineLabelOf(machines, "remote:b")).toBe("node-b");
    expect(machineLabelOf(machines, "remote:gone")).toBe("remote:gone");
  });

  it("takes an absolute folder path in normal form and leaves the rest to the machine's Node", () => {
    expect(folderProblemOf(" /srv/work ")).toBeUndefined();
    expect(folderProblemOf("")).toBe("Type the folder's absolute path.");
    expect(folderProblemOf("srv/work")).toMatch(/absolute path/u);
    expect(folderProblemOf("/")).toMatch(/absolute path/u);
    ["/srv/work/", "/srv//work", "/srv/./work", "/srv/../etc"].forEach(
      (path) => {
        expect(folderProblemOf(path)).toBe(
          "Write the path without a trailing /, an empty part, . or ..",
        );
      },
    );
  });
});
