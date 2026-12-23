import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fakeHealth, fakeUnits } from "../../testing/fakes.ts";
import { makeRelease } from "../../testing/release.ts";
import { makeGate, sleep } from "../../testing/timing.ts";
import { COLOR_PORTS } from "../forward/index.ts";
import { HealthError } from "../state/index.ts";

import { EXIT, runCommand } from "./swap-command.ts";

const KEY_VALUE =
  /^(version|color|previous)=[^\n]*\n(color|previous|version)=[^\n]*\n(previous|version|color)=[^\n]*\n$/u;

describe("the maia-web-swap command", () => {
  let scratch = "";
  let root = "";
  let reports: string[] = [];

  const run = (
    argv: string[],
    health: Parameters<typeof fakeHealth>[0] = {},
  ) => {
    const units = fakeUnits();
    return Effect.runPromise(
      runCommand(argv, {
        colorPorts: COLOR_PORTS,
        drainMs: 10,
        healthMs: 1000,
        overallMs: 10_000,
        report: (line) => reports.push(line),
        root,
      }).pipe(Effect.provide(Layer.mergeAll(units.layer, fakeHealth(health)))),
    ).then((result) => ({ ...result, calls: units.calls }));
  };

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "maia-web-command-"));
    root = join(scratch, "state");
    reports = [];
  });

  afterEach(async () => {
    await rm(scratch, { force: true, recursive: true });
  });

  it.each([
    ["no argument", []],
    ["two arguments", ["/releases/one", "/releases/two"]],
    ["a relative release folder", ["releases/one"]],
    ["a release folder with a line break", ["/releases/one\nversion=evil"]],
    ["--status with another argument", ["--status", "/releases/one"]],
  ])("ends with 2 and prints nothing for %s", async (_name, argv) => {
    const result = await run(argv);
    expect(result.code).toBe(EXIT.usage);
    expect(result.stdout).toBe("");
    expect(result.calls).toStrictEqual([]);
    expect(reports).toHaveLength(1);
  });

  it("prints empty values for --status while nothing ever swapped in", async () => {
    const result = await run(["--status"]);
    expect(result).toMatchObject({
      code: 0,
      stdout: "version=\ncolor=\nprevious=\n",
    });
  });

  it("prints version, color and previous after a swap, and the same for --status", async () => {
    const one = await makeRelease(join(scratch, "one"), "1.0.0");
    const two = await makeRelease(join(scratch, "two"), "2.0.0");
    const first = await run([one]);
    expect(first.stdout).toBe("version=1.0.0\ncolor=blue\nprevious=\n");
    const second = await run([two]);
    expect(second.code).toBe(EXIT.ok);
    expect(second.stdout).toBe(
      `version=2.0.0\ncolor=green\nprevious=${await realpath(one)}\n`,
    );
    expect(second.stdout).toMatch(KEY_VALUE);
    const status = await run(["--status"]);
    expect(status.stdout).toBe(second.stdout);
    expect(reports).toStrictEqual([]);
  });

  it("ends with 0 and changes nothing for the release that is live", async () => {
    const one = await makeRelease(join(scratch, "one"), "1.0.0");
    const first = await run([one]);
    const again = await run([one]);
    expect(again).toMatchObject({ code: EXIT.ok, stdout: first.stdout });
    expect(again.calls).toStrictEqual([]);
  });

  it("ends with 1, prints nothing and says why on standard error when the new colour is unhealthy", async () => {
    const one = await makeRelease(join(scratch, "one"), "1.0.0");
    const result = await run([one], {
      check: () => Effect.fail(new HealthError({ message: "no answer" })),
    });
    expect(result.code).toBe(EXIT.failed);
    expect(result.stdout).toBe("");
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain("blue did not pass its health check");
  });

  it("ends with 1 for a release folder that is not a release", async () => {
    const result = await run([join(scratch, "missing")]);
    expect(result.code).toBe(EXIT.failed);
    expect(result.stdout).toBe("");
    expect(result.calls).toStrictEqual([]);
  });

  it("ends with 75 and prints nothing while another swap runs", async () => {
    const one = await makeRelease(join(scratch, "one"), "1.0.0");
    const two = await makeRelease(join(scratch, "two"), "2.0.0");
    const gate = makeGate();
    const running = run([one], {
      check: () => Effect.promise(() => gate.opened),
    });
    await sleep(150);
    const busy = await run([two]);
    gate.open();
    const finished = await running;
    expect(busy).toMatchObject({ calls: [], code: EXIT.busy, stdout: "" });
    expect(finished.code).toBe(EXIT.ok);
  });
});
