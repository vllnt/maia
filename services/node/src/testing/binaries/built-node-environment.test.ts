import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseMaiaConfig } from "@maiaos/sdk/config";
import { describe, expect, it } from "vitest";

import { builtNodeHomeEnvironment } from "./built-node-environment.js";

/** Test sources that resolve the built Node and pass an argument that starts it. */
const builtNodeBundle = "dist/bin/maia-node.mjs";
const startsNode = /["'`]--desktop["'`]/u;
const testSource = /(?:\.test\.ts|(?:^|\/)testing\/[^/]+\.ts)$/u;

/** The import names the helper once; a spawn site names it again to pass it on. */
const passesHelper = (text: string) =>
  text.split("builtNodeHomeEnvironment").length > 2;

/** Files that match but need no test home, each with why. */
const needsNoTestHome: Readonly<Record<string, string>> = {
  ["bin/bin.integration.test.ts"]:
    "starts the Node on purpose with only HOME and PATH, and admits no Session",
  ["command-line/node-cli.integration.test.ts"]:
    "feeds invalid arguments that exit before the Node starts",
};

const sourceDirectory = fileURLToPath(new URL("../..", import.meta.url));

describe("built Node test environment", () => {
  it("points the Node at a home whose config.toml turns the compile cache and host headroom admission off", () => {
    const root = mkdtempSync(join(tmpdir(), "maia-built-home-"));
    try {
      const home = join(root, ".maia");
      expect(builtNodeHomeEnvironment(home)).toEqual({ ["MAIA_HOME"]: home });
      const file = join(home, "config.toml");
      const { node } = parseMaiaConfig({
        file,
        text: readFileSync(file, "utf8"),
      });
      expect(node.compileCache).toBe(false);
      expect(node.headroomEnabled).toBe(false);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("is passed by every test source that starts the built Node", () => {
    const starters = readdirSync(sourceDirectory, {
      encoding: "utf8",
      recursive: true,
    })
      .filter((path) => testSource.test(path))
      .map((path) => ({
        path,
        text: readFileSync(`${sourceDirectory}${path}`, "utf8"),
      }))
      .filter(
        ({ text }) => text.includes(builtNodeBundle) && startsNode.test(text),
      );
    expect(starters.length).toBeGreaterThan(0);
    expect(
      starters
        .filter(
          ({ path, text }) => !(path in needsNoTestHome) && !passesHelper(text),
        )
        .map(({ path }) => path),
      "Add builtNodeHomeEnvironment (testing/binaries/built-node-environment.ts) to the environment of each built-Node spawn here, or list the file in needsNoTestHome with the reason it needs none.",
    ).toEqual([]);
    expect(
      Object.keys(needsNoTestHome).filter(
        (path) => !starters.some((starter) => starter.path === path),
      ),
      "needsNoTestHome lists a file the rule no longer matches; remove it.",
    ).toEqual([]);
  });
});
