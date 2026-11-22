import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { defaultNodeSettings, resolveNodeSettings } from "../settings/index.js";

import { builtNodeHeadroomEnvironment } from "./built-node-environment.js";

/** Test sources that resolve the built Node and pass an argument that starts it. */
const builtNodeBundle = "dist/bin/maia-node.mjs";
const startsNode = /["'`]--desktop["'`]/u;
const testSource = /(?:\.test\.ts|(?:^|\/)testing\/[^/]+\.ts)$/u;

/** The import names the helper once; a spawn site names it again to pass it on. */
const passesHelper = (text: string) =>
  text.split("builtNodeHeadroomEnvironment").length > 2;

/** Files that match but need no headroom variable, each with why. */
const needsNoHeadroomVariable: Readonly<Record<string, string>> = {
  ["bin/bin.integration.test.ts"]:
    "starts the Node on purpose with only HOME and PATH, and admits no Session",
  ["command-line/node-cli.integration.test.ts"]:
    "feeds invalid arguments that exit before the Node starts",
};

const sourceDirectory = fileURLToPath(new URL("..", import.meta.url));

describe("built Node test environment", () => {
  it.effect(
    "turns host headroom admission off in the Node's configuration",
    () =>
      Effect.gen(function* () {
        const { settings } = yield* resolveNodeSettings({
          environment: builtNodeHeadroomEnvironment,
          file: defaultNodeSettings,
          version: "0.0.0",
        });
        expect(settings.headroomEnabled).toBe(false);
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
          ({ path, text }) =>
            !(path in needsNoHeadroomVariable) && !passesHelper(text),
        )
        .map(({ path }) => path),
      "Add builtNodeHeadroomEnvironment (testing/built-node-environment.ts) to the environment of each built-Node spawn here, or list the file in needsNoHeadroomVariable with the reason it needs none.",
    ).toEqual([]);
    expect(
      Object.keys(needsNoHeadroomVariable).filter(
        (path) => !starters.some((starter) => starter.path === path),
      ),
      "needsNoHeadroomVariable lists a file the rule no longer matches; remove it.",
    ).toEqual([]);
  });
});
