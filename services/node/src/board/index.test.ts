import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { isTestFile } from "../testing/source-tree.js";

const BOARD_ROOT = fileURLToPath(new URL(".", import.meta.url));

/** The file that defines the one routing function for the kernel task changes. */
const ROUTER_DEFINITION = /export const callBoardKernel\b/u;

/** A call to `kernelCall`, plain or with type arguments. */
const DIRECT_KERNEL_CALL = /\bkernelCall\s*[(<]/u;

/** Every board source file except the tests, which drive a kernel operation directly to prove its transaction. */
const sources = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") && !isTestFile(entry.name) ? [path] : [];
  });

const filesMatching = (pattern: RegExp): readonly string[] =>
  sources(BOARD_ROOT)
    .filter((path) => pattern.test(readFileSync(path, "utf8")))
    .map((path) => relative(BOARD_ROOT, path))
    .toSorted();

describe("the board's kernel routing", () => {
  it("runs every kernel task change through callBoardKernel, the one file that calls kernelCall", () => {
    const [definition, ...extra] = filesMatching(ROUTER_DEFINITION);
    expect(
      definition,
      "callBoardKernel is not defined under services/node/src/board/; move this guard with it",
    ).toBeDefined();
    expect(extra).toEqual([]);
    const direct = filesMatching(DIRECT_KERNEL_CALL).filter(
      (path) => path !== definition,
    );
    expect(
      direct,
      `Route these board files through callBoardKernel in ${definition ?? ""} instead of calling kernelCall directly: ${direct.join(", ")}`,
    ).toEqual([]);
  });
});
