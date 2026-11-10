import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { ConfigProvider, Effect } from "effect";
import { describe, expect } from "vitest";

import { readHeadroomConfig } from "../configuration/index.js";

import { builtNodeHeadroomEnvironment } from "./built-node-environment.js";

/** Test sources that resolve the built Node and pass an argument that starts it. */
const builtNodeBundle = "dist/bin/maia-node.mjs";
const startsNode = /["'`]--desktop["'`]/u;
const testSource = /(?:\.test\.ts|(?:^|\/)testing\/[^/]+\.ts)$/u;

/** The import names the helper once; a spawn site names it again to pass it on. */
const passesHelper = (text: string) =>
  text.split("builtNodeHeadroomEnvironment").length > 2;

/** Files that match but never start a Node, each with why. */
const startNoNode: Readonly<Record<string, string>> = {
  ["command-line/node-cli.integration.test.ts"]:
    "feeds invalid arguments that exit before the Node starts",
};

const sourceDirectory = fileURLToPath(new URL("..", import.meta.url));

describe("built Node test environment", () => {
  it.effect(
    "turns host headroom admission off in the Node's configuration",
    () =>
      Effect.gen(function* () {
        const config = yield* readHeadroomConfig.pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown(builtNodeHeadroomEnvironment),
            ),
          ),
        );
        expect(config.enabled).toBe(false);
      }),
  );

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
          ({ path, text }) => !(path in startNoNode) && !passesHelper(text),
        )
        .map(({ path }) => path),
      "Add builtNodeHeadroomEnvironment (testing/built-node-environment.ts) to the environment of each built-Node spawn here, or list the file in startNoNode with the reason it starts no Node.",
    ).toEqual([]);
    expect(
      Object.keys(startNoNode).filter(
        (path) => !starters.some((starter) => starter.path === path),
      ),
      "startNoNode lists a file the rule no longer matches; remove it.",
    ).toEqual([]);
  });
});
