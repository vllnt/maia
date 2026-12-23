import { join } from "node:path";

import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import { specBoundary } from "./spec-boundary.ts";

const WEB = join(import.meta.dirname, "../..");

/** Every source file of the app matches a config; the boundary then skips the adapter. */
const CONFIG: Linter.Config[] = [{ files: specBoundary.files }, specBoundary];

/** The boundary's messages for `code` saved at `path` in the web app. */
const errorsAt = (path: string, code: string): readonly string[] =>
  new Linter({ configType: "flat", cwd: WEB })
    .verify(code, CONFIG, { filename: join(WEB, path) })
    .map(({ message }) => message);

const IMPORTS = [
  'import { z } from "zod";',
  'import * as classic from "zod/v4";',
  'import { defineCatalog } from "@json-render/core";',
  'export { Renderer } from "@json-render/react";',
];

describe("the UI spec adapter boundary", () => {
  it("refuses each json-render and Zod import outside src/spec and names the adapter", () => {
    const outside = ["src/threads/board.tsx", "app/page.tsx", "scripts/a.ts"];
    const errors = outside.map((path) =>
      IMPORTS.flatMap((code) => errorsAt(path, code)),
    );
    expect(errors.map((found) => found.length)).toEqual(
      outside.map(() => IMPORTS.length),
    );
    expect(errors.flat().every((error) => error.includes("src/spec"))).toBe(
      true,
    );
  });

  it("lets the adapter import them, and others import the adapter", () => {
    expect(
      IMPORTS.flatMap((code) => errorsAt("src/spec/catalog.ts", code)),
    ).toEqual([]);
    expect(
      errorsAt("src/threads/board.tsx", 'import { readSpec } from "../spec";'),
    ).toEqual([]);
  });
});
