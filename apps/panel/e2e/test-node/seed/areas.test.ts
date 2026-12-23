import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { areaSeedFiles } from "./areas.js";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("areaSeedFiles", () => {
  it("finds every seed-<area>.ts file that sits beside areas.ts", async () => {
    const beside = readdirSync(HERE)
      .filter((name) => /^seed-.+\.ts$/u.test(name))
      .sort();
    expect(beside.length).toBeGreaterThan(0);
    expect(await areaSeedFiles()).toEqual(beside);
  });
});
