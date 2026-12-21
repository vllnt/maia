import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { buildOf, NO_BUILD } from "./build";

const MENUS = { app: [], file: [], go: [], help: [], view: [] };

/** A run that runs each program at once. */
const runAtOnce = (program: Effect.Effect<void>) => {
  Effect.runSync(program);
};

/** A shell that records what the page asked of it. */
const recordedShell = () => {
  const calls: string[] = [];
  const shell = {
    bindMenu: (_menus: unknown, onPick: (id: string) => void) =>
      Effect.sync(() => {
        calls.push("bind");
        onPick("settings");
      }),
    setBadge: (count: number) =>
      Effect.sync(() => {
        calls.push(`badge ${String(count)}`);
      }),
  };
  return { calls, run: runAtOnce, shell };
};

describe("buildOf", () => {
  it("gives the browser the build alone, with no menu bar or badge", () => {
    const build = buildOf(NO_BUILD, undefined, () => {
      // The browser has no shell program to run.
    });
    expect(build).toEqual(NO_BUILD);
    expect(build).not.toHaveProperty("bindMenu");
    expect(build).not.toHaveProperty("setBadge");
  });

  it("keeps a dev Node's checkout and runs the shell's menu bar and badge through the page's runtime", () => {
    const { calls, run, shell } = recordedShell();
    const picked: string[] = [];
    const build = buildOf(
      { ...NO_BUILD, channel: "dev", checkout: "main" },
      shell,
      run,
    );
    expect(build).toMatchObject({ channel: "dev", checkout: "main" });
    build.bindMenu?.(MENUS, (id) => {
      picked.push(id);
    });
    build.setBadge?.(3);
    expect(calls).toEqual(["bind", "badge 3"]);
    expect(picked).toEqual(["settings"]);
  });
});
