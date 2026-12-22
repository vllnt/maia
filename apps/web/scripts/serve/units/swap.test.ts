import { mkdtemp, readFile, readlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  failingFirst,
  fakeHealth,
  fakeUnits,
  type UnitCall,
} from "../../testing/fakes.ts";
import { makeRelease } from "../../testing/release.ts";
import { makeGate, sleep } from "../../testing/timing.ts";
import { COLOR_PORTS } from "../forward/index.ts";
import { HealthError } from "../state/index.ts";

import { type Live, status, swap, type SwapConfig } from "./swap.ts";

type Setup = {
  readonly failing?: readonly UnitCall[];
  readonly health?: Parameters<typeof fakeHealth>[0];
  readonly overallMs?: number;
};

describe("maia-web-swap", () => {
  let root = "";
  let scratch = "";
  let reports: string[] = [];

  const config = (overallMs = 20_000): SwapConfig => ({
    colorPorts: COLOR_PORTS,
    drainMs: 10,
    healthMs: 2500,
    overallMs,
    report: (line) => reports.push(line),
    root,
  });

  const release = (name: string, version: string) =>
    makeRelease(join(scratch, name), version);

  /** One swap with fake units and health, ending in its outcome (a result or the error). */
  const attempt = async (folder: string, setup: Setup = {}) => {
    const units = fakeUnits(setup.failing);
    const layer = Layer.mergeAll(units.layer, fakeHealth(setup.health));
    const outcome = await Effect.runPromise(
      swap(folder, config(setup.overallMs)).pipe(
        Effect.map((live): Live | { readonly _tag: string } => live),
        Effect.catch((error) => Effect.succeed({ _tag: error._tag })),
        Effect.provide(layer),
      ),
    );
    return { calls: units.calls, outcome };
  };

  const stateText = () => readFile(join(root, "upstream.json"), "utf8");

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "maia-web-swap-"));
    root = join(scratch, "state");
    reports = [];
  });

  afterEach(async () => {
    await rm(scratch, { force: true, recursive: true });
  });

  it("starts blue on the first deploy and has no old colour to stop", async () => {
    const one = await release("one", "1.0.0");
    const { calls, outcome } = await attempt(one);
    expect(outcome).toStrictEqual({
      color: "blue",
      previous: "",
      version: "1.0.0",
    });
    expect(calls).toStrictEqual([
      "stop blue",
      "resetFailed blue",
      "start blue",
      "enable blue",
    ]);
    expect(JSON.parse(await stateText())).toStrictEqual({
      color: "blue",
      previous: "",
      release: await realpath(one),
      version: "1.0.0",
    });
  });

  it("runs the colour from the release through the colour's link", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    await attempt(one);
    await attempt(two);
    expect(await readlink(join(root, "colors", "blue"))).toBe(
      await realpath(one),
    );
    expect(await readlink(join(root, "colors", "green"))).toBe(
      await realpath(two),
    );
  });

  it("starts the idle colour, switches, then stops the old colour on the next deploy", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    await attempt(one);
    const { calls, outcome } = await attempt(two);
    expect(outcome).toStrictEqual({
      color: "green",
      previous: await realpath(one),
      version: "2.0.0",
    });
    expect(calls).toStrictEqual([
      "stop green",
      "resetFailed green",
      "start green",
      "enable green",
      "stop blue",
      "disable blue",
    ]);
    expect(await Effect.runPromise(status(root))).toStrictEqual(outcome);
  });

  it("alternates colours deploy after deploy", async () => {
    const releases = await Promise.all(
      ["a", "b", "c"].map((name) => release(name, `1.0.${name}`)),
    );
    const colors: string[] = [];
    await releases.reduce(async (before, folder) => {
      await before;
      const { outcome } = await attempt(folder);
      colors.push("color" in outcome ? outcome.color : "failed");
    }, Promise.resolve());
    expect(colors).toStrictEqual(["blue", "green", "blue"]);
  });

  it("does nothing for the release that is live already", async () => {
    const one = await release("one", "1.0.0");
    await attempt(one);
    const before = await stateText();
    const again = await attempt(one);
    expect(again.calls).toStrictEqual([]);
    expect(again.outcome).toStrictEqual({
      color: "blue",
      previous: "",
      version: "1.0.0",
    });
    expect(await stateText()).toBe(before);
  });

  it("keeps the old colour live and stops the new one when the new one fails its health check", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    await attempt(one);
    const before = await stateText();
    const { calls, outcome } = await attempt(two, {
      health: {
        check: () => Effect.fail(new HealthError({ message: "no answer" })),
      },
      overallMs: 20_000,
    });
    expect(outcome).toStrictEqual({ _tag: "HealthError" });
    expect(await stateText()).toBe(before);
    expect(calls).toStrictEqual([
      "stop green",
      "resetFailed green",
      "start green",
      "stop green",
      "resetFailed green",
    ]);
  }, 15_000);

  it("rolls back a first deploy that fails and leaves no state", async () => {
    const one = await release("one", "1.0.0");
    const { calls, outcome } = await attempt(one, {
      failing: ["enable blue"],
    });
    expect(outcome).toStrictEqual({ _tag: "UnitError" });
    expect(calls).toStrictEqual([
      "stop blue",
      "resetFailed blue",
      "start blue",
      "enable blue",
      "stop blue",
      "resetFailed blue",
    ]);
    expect(await Effect.runPromise(status(root))).toStrictEqual({
      color: "",
      previous: "",
      version: "",
    });
  });

  it("stops the new colour when its unit fails to start", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    await attempt(one);
    const before = await stateText();
    const { calls, outcome } = await attempt(two, { failing: ["start green"] });
    expect(outcome).toStrictEqual({ _tag: "UnitError" });
    expect(calls).toStrictEqual([
      "stop green",
      "resetFailed green",
      "start green",
      "stop green",
      "resetFailed green",
    ]);
    expect(await stateText()).toBe(before);
  });

  it("refuses a colour port that something else holds, before it starts anything", async () => {
    const one = await release("one", "1.0.0");
    const { calls, outcome } = await attempt(one, {
      health: { taken: [COLOR_PORTS.blue] },
    });
    expect(outcome).toStrictEqual({ _tag: "HealthError" });
    expect(calls).toStrictEqual(["stop blue", "resetFailed blue"]);
  });

  it("puts the old colour back when stopping it fails after the switch", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    await attempt(one);
    const before = await stateText();
    const { calls, outcome } = await attempt(two, { failing: ["stop blue"] });
    expect(outcome).toStrictEqual({ _tag: "UnitError" });
    expect(await stateText()).toBe(before);
    expect(calls).toStrictEqual([
      "stop green",
      "resetFailed green",
      "start green",
      "enable green",
      "stop blue",
      "stop green",
      "resetFailed green",
      "disable green",
      "start blue",
    ]);
  });

  it("clears the failed state of the colour before it starts it", async () => {
    const one = await release("one", "1.0.0");
    const { calls } = await attempt(one);
    expect(calls.indexOf("resetFailed blue")).toBeGreaterThan(
      calls.indexOf("stop blue"),
    );
    expect(calls.indexOf("resetFailed blue")).toBeLessThan(
      calls.indexOf("start blue"),
    );
  });

  it("goes on when clearing the failed state fails", async () => {
    const one = await release("one", "1.0.0");
    const { outcome } = await attempt(one, { failing: ["resetFailed blue"] });
    expect(outcome).toStrictEqual({
      color: "blue",
      previous: "",
      version: "1.0.0",
    });
    expect(reports).toStrictEqual([]);
  });

  it("goes on when disabling the old colour fails, and says so", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    await attempt(one);
    const { outcome } = await attempt(two, { failing: ["disable blue"] });
    expect(outcome).toStrictEqual({
      color: "green",
      previous: await realpath(one),
      version: "2.0.0",
    });
    expect(reports).toStrictEqual(["warning: disable blue failed"]);
  });

  it("rolls back and fails when the swap runs out of time", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    await attempt(one);
    const before = await stateText();
    const { calls, outcome } = await attempt(two, {
      health: { check: () => Effect.never },
      overallMs: 300,
    });
    expect(outcome).toStrictEqual({ _tag: "SwapTimeout" });
    expect(await stateText()).toBe(before);
    expect(calls).toStrictEqual([
      "stop green",
      "resetFailed green",
      "start green",
      "stop green",
      "resetFailed green",
    ]);
  });

  it("waits for a colour that needs a few tries", async () => {
    const one = await release("one", "1.0.0");
    const { outcome } = await attempt(one, {
      health: { check: failingFirst(2) },
    });
    expect(outcome).toStrictEqual({
      color: "blue",
      previous: "",
      version: "1.0.0",
    });
  }, 15_000);

  it.each([
    [
      "a folder that does not exist",
      () => Promise.resolve(join(scratch, "missing")),
    ],
    [
      "a folder without a release file",
      async () => {
        const folder = await release("bare", "1.0.0");
        await rm(join(folder, "maia-web.release.json"));
        return folder;
      },
    ],
    [
      "a version that breaks a key=value line",
      async () => release("broken", "1.0.0\nversion=evil"),
    ],
    [
      "a folder without the server",
      async () => {
        const folder = await release("empty", "1.0.0");
        await rm(join(folder, "apps"), { force: true, recursive: true });
        return folder;
      },
    ],
  ])("rejects %s before it touches a unit", async (_name, prepare) => {
    const folder = await prepare();
    const { calls, outcome } = await attempt(folder);
    expect(outcome).toStrictEqual({ _tag: "ReleaseError" });
    expect(calls).toStrictEqual([]);
    await expect(readFile(join(root, "upstream.json"))).rejects.toThrow();
  });

  it("runs one swap at a time: a second swap is busy and changes nothing", async () => {
    const one = await release("one", "1.0.0");
    const two = await release("two", "2.0.0");
    const gate = makeGate();
    const slow = attempt(one, {
      health: { check: () => Effect.promise(() => gate.opened) },
    });
    await sleep(150);
    const second = await attempt(two);
    expect(second.outcome).toStrictEqual({ _tag: "BusyError" });
    expect(second.calls).toStrictEqual([]);
    gate.open();
    const first = await slow;
    expect(first.outcome).toStrictEqual({
      color: "blue",
      previous: "",
      version: "1.0.0",
    });
  });

  it("reads the live state without a change", async () => {
    expect(await Effect.runPromise(status(root))).toStrictEqual({
      color: "",
      previous: "",
      version: "",
    });
    const one = await release("one", "1.0.0");
    await attempt(one);
    const before = await stateText();
    expect(await Effect.runPromise(status(root))).toStrictEqual({
      color: "blue",
      previous: "",
      version: "1.0.0",
    });
    expect(await stateText()).toBe(before);
  });
});
