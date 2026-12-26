import assert from "node:assert/strict";
import test from "node:test";

import { withPackages } from "../onboarding/drive.mjs";

import { pointAtTarballs } from "./packed-build.mjs";

const TARBALLS = new Map([
  ["@maiaos/agent", "/packs/maiaos-agent-0.0.0.tgz"],
  ["@maiaos/cli", "/packs/maiaos-cli-0.0.0.tgz"],
  ["@maiaos/node", "/packs/maiaos-node-0.0.0.tgz"],
  ["@maiaos/sdk", "/packs/maiaos-sdk-0.0.0.tgz"],
]);

void test("a packed manifest points its public dependencies at their tarballs and keeps the rest", () => {
  const manifest = {
    dependencies: {
      ["@maiaos/agent"]: "0.0.0",
      ["@maiaos/sdk"]: "0.0.0",
      effect: "4.0.0",
    },
    name: "@maiaos/cli",
    optionalDependencies: { ["@maiaos/agent"]: "0.0.0" },
    version: "0.0.0",
  };
  assert.deepEqual(pointAtTarballs(manifest, TARBALLS), {
    dependencies: {
      ["@maiaos/agent"]: "file:/packs/maiaos-agent-0.0.0.tgz",
      ["@maiaos/sdk"]: "file:/packs/maiaos-sdk-0.0.0.tgz",
      effect: "4.0.0",
    },
    name: "@maiaos/cli",
    optionalDependencies: {
      ["@maiaos/agent"]: "file:/packs/maiaos-agent-0.0.0.tgz",
    },
    version: "0.0.0",
  });
});

void test("a manifest without public dependencies stays as it is, and a missing tarball throws", () => {
  const manifest = { dependencies: { effect: "4.0.0" }, name: "@maiaos/agent" };
  assert.deepEqual(pointAtTarballs(manifest, TARBALLS), manifest);
  assert.throws(
    () =>
      pointAtTarballs(
        { dependencies: { ["@maiaos/protocol"]: "0.0.0" } },
        TARBALLS,
      ),
    /no tarball of @maiaos\/protocol/u,
  );
});

void test("the install line takes the packed build in place of each published package it names", () => {
  const adaptations = /** @type {string[]} */ ([]);
  const line =
    "pnpm add -g --ignore-scripts --config.minimum-release-age-exclude='@maiaos/*' @maiaos/cli@canary @maiaos/node@canary";
  assert.equal(
    withPackages(line, adaptations, TARBALLS),
    "pnpm add -g --ignore-scripts --config.minimum-release-age-exclude='@maiaos/*' /packs/maiaos-cli-0.0.0.tgz /packs/maiaos-node-0.0.0.tgz",
  );
  assert.deepEqual(adaptations, [
    "@maiaos/cli@canary ran as this checkout's packed build of @maiaos/cli",
    "@maiaos/node@canary ran as this checkout's packed build of @maiaos/node",
  ]);
  assert.throws(
    () => withPackages("pnpm add -g @maiaos/panel@canary", [], TARBALLS),
    /no packed build of @maiaos\/panel/u,
  );
});

void test("the install line takes a published version in place of the dist-tag it names", () => {
  const adaptations = /** @type {string[]} */ ([]);
  const published = new Map([
    ["@maiaos/cli", "@maiaos/cli@0.1.0-canary.7"],
    ["@maiaos/node", "@maiaos/node@canary"],
  ]);
  assert.equal(
    withPackages(
      "pnpm add -g @maiaos/cli@canary @maiaos/node@canary",
      adaptations,
      published,
    ),
    "pnpm add -g @maiaos/cli@0.1.0-canary.7 @maiaos/node@canary",
  );
  assert.deepEqual(adaptations, [
    "@maiaos/cli@canary ran as @maiaos/cli@0.1.0-canary.7",
  ]);
});
