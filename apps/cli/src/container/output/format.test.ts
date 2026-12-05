import assert from "node:assert/strict";
import test from "node:test";

import type {
  ContainerIndexListResult,
  ContainerListResult,
} from "@maiaos/sdk";

import { formatContainerResult, isContainerResult } from "./format.js";

const at = "2026-08-21T00:00:00.000Z";

void test("container text keeps one line per container and blanks control bytes", () => {
  const result: ContainerListResult = {
    items: [
      {
        createdAt: at,
        id: "container_01",
        name: "Personal\u001B[2J",
        revision: "1",
        schemaVersion: "maia.container/v1",
        updatedAt: at,
      },
    ],
    method: "container.list",
  };
  const output = { command: result.method, result };
  assert.equal(isContainerResult(output), true);
  assert.equal(isContainerResult({ command: "project.list" }), false);
  assert.equal(
    formatContainerResult(output),
    "CONTAINER     NAME          REVISION\ncontainer_01  Personal�[2J  1\n",
  );
});

void test("container index text lists each container, its Project count and each Project with its path", () => {
  const container = {
    createdAt: at,
    id: "container_01",
    name: "Personal",
    revision: "1",
    schemaVersion: "maia.container/v1",
    updatedAt: at,
  } as const;
  const result: ContainerIndexListResult = {
    items: [
      {
        container,
        projectCount: 2,
        projects: [
          {
            id: "project_01",
            name: "Notes",
            path: "/work/no\ttes",
            revision: "1",
          },
          { id: "project_02", name: "Draft", revision: "3" },
        ],
      },
      {
        container: { ...container, id: "container_02", name: "Empty" },
        projectCount: 1,
        projects: [],
      },
    ],
    method: "container.index.list",
  };
  assert.equal(
    formatContainerResult({ command: result.method, result }),
    "container_01\tPersonal\t2 Projects\n\tproject_01\tNotes\t/work/no�tes\n\tproject_02\tDraft\ncontainer_02\tEmpty\t1 Project\n",
  );
  assert.equal(
    formatContainerResult({
      command: result.method,
      result: { items: [], method: "container.index.list" },
    }),
    "No containers.\n",
  );
});

void test("a container list or index the Node continues ends with the next page", () => {
  const list: ContainerListResult = {
    items: [],
    method: "container.list",
    nextCursor: "20",
  };
  const index: ContainerIndexListResult = {
    items: [],
    method: "container.index.list",
    nextCursor: "cursor_20",
  };
  assert.match(
    formatContainerResult({ command: list.method, result: list }),
    /\nnext: --after 20\n$/u,
  );
  assert.match(
    formatContainerResult({ command: index.method, result: index }),
    /\nnext: --after cursor_20\n$/u,
  );
});
