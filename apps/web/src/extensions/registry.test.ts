import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { readSpec } from "../spec";

import {
  activeExtensions,
  BOARD_EXTENSION,
  DISABLED_EXTENSIONS,
  SHELL_EXTENSIONS,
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
    expect(DISABLED_EXTENSIONS).toEqual([]);
    expect(activeExtensions(SHELL_EXTENSIONS, [])).toEqual(SHELL_EXTENSIONS);
    expect(
      activeExtensions(SHELL_EXTENSIONS, [BOARD_EXTENSION]).map(({ id }) => id),
    ).toEqual([]);
  });
});
