import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { afterEach, describe, expect } from "vitest";

import { actionBatch, detectBrowserAutomation } from "./automation.js";

const roots: string[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

/** A folder holding an `agent-browser` that prints `version`, as the first PATH entry. */
const pathWith = (version: string): string => {
  const root = mkdtempSync(join(tmpdir(), "maia-automation-"));
  roots.push(root);
  const executable = join(root, "agent-browser");
  writeFileSync(executable, `#!/bin/sh\necho "agent-browser ${version}"\n`);
  chmodSync(executable, 0o755);
  return `${root}:/usr/bin:/bin`;
};

describe("detecting the external automation CLI", () => {
  it.effect("takes the pinned release on PATH", () =>
    Effect.map(detectBrowserAutomation(pathWith("0.45.0")), (found) => {
      expect(Option.isSome(found)).toBe(true);
    }),
  );

  it.effect(
    "falls back to the built-in driver without it or at another release",
    () =>
      Effect.gen(function* () {
        const empty = mkdtempSync(join(tmpdir(), "maia-automation-"));
        roots.push(empty);
        expect(Option.isNone(yield* detectBrowserAutomation(empty))).toBe(true);
        expect(
          Option.isNone(yield* detectBrowserAutomation(pathWith("0.44.0"))),
        ).toBe(true);
        expect(
          Option.isNone(yield* detectBrowserAutomation(pathWith("0.45.0-rc"))),
        ).toBe(true);
      }),
  );
});

describe("an action's batch", () => {
  it("keeps text and keys that look like flags as values", () => {
    expect(
      actionBatch({
        action: "type",
        ref: "e2",
        submit: true,
        text: "--cdp ws://198.51.100.1/",
      }),
    ).toEqual([
      ["fill", "@e2", "--", "--cdp ws://198.51.100.1/"],
      ["press", "--", "Enter"],
    ]);
    expect(actionBatch({ action: "press", key: "Tab", ref: "e3" })).toEqual([
      ["focus", "@e3"],
      ["press", "--", "Tab"],
    ]);
    expect(
      actionBatch({ action: "select", ref: "e4", values: ["--json", "b"] }),
    ).toEqual([["select", "@e4", "--json", "b"]]);
    expect(actionBatch({ action: "click", ref: "f1e5" })).toEqual([
      ["click", "@f1e5"],
    ]);
  });
});
