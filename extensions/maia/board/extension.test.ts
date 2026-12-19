import { readdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import extension from "./extension.json" with { type: "json" };

const folder = dirname(fileURLToPath(import.meta.url));

describe("the Board extension", () => {
  it("is named after its publisher and folder", () => {
    expect(extension.id).toBe(`maia.${basename(folder)}`);
  });

  it("declares each view its views folder holds, and nothing else", () => {
    const held = readdirSync(`${folder}/views`)
      .filter((file) => !file.endsWith(".test.ts"))
      .map((file) => `views/${file}`);
    expect(extension.views).toEqual(held);
  });
});
