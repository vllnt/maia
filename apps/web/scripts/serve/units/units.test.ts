import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Fiber } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sleep } from "../../testing/timing.ts";

import { systemdUnits, Units } from "./units.ts";

/** A `systemctl` stand-in on PATH: it logs its arguments, then runs `body`. */
const installFake = async (folder: string, body: string) => {
  const script = join(folder, "systemctl");
  await writeFile(
    script,
    `#!/bin/sh\necho "$@" >> "${join(folder, "calls.log")}"\n${body}\n`,
  );
  await chmod(script, 0o755);
};

const call = (verb: "disable" | "enable" | "resetFailed" | "start" | "stop") =>
  Effect.gen(function* () {
    const units = yield* Units;
    yield* units[verb]("green");
  }).pipe(Effect.provide(systemdUnits));

describe("the systemd units", () => {
  let folder = "";
  let path = "";

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "maia-web-units-"));
    path = process.env.PATH ?? "";
    process.env.PATH = `${folder}:${path}`;
  });

  afterEach(async () => {
    process.env.PATH = path;
    await rm(folder, { force: true, recursive: true });
  });

  it.each([
    ["disable", "disable"],
    ["enable", "enable"],
    ["resetFailed", "reset-failed"],
    ["start", "start"],
    ["stop", "stop"],
  ] as const)(
    "runs %s as systemctl --user %s on the colour's template instance",
    async (verb, command) => {
      await installFake(folder, "exit 0");
      await Effect.runPromise(call(verb));
      expect(await readFile(join(folder, "calls.log"), "utf8")).toBe(
        `--user ${command} maia-web@green.service\n`,
      );
    },
  );

  it("fails with the first line systemctl printed and nothing more", async () => {
    await installFake(
      folder,
      'echo "Failed to start maia-web@green.service: Unit not found." >&2\necho "second line with detail" >&2\nexit 5',
    );
    const error = await Effect.runPromise(Effect.flip(call("start")));
    expect(error._tag).toBe("UnitError");
    expect(error.message).toBe(
      "systemctl --user start maia-web@green.service: Failed to start maia-web@green.service: Unit not found.",
    );
  });

  it("kills the running systemctl when the swap interrupts the call", async () => {
    await installFake(
      folder,
      `echo $$ > "${join(folder, "pid")}"\nexec sleep 30`,
    );
    const fiber = Effect.runFork(call("stop"));
    await sleep(500);
    const text = await readFile(join(folder, "pid"), "utf8");
    const pid = Number(text.trim());
    expect(() => process.kill(pid, 0)).not.toThrow();
    await Effect.runPromise(Fiber.interrupt(fiber));
    await sleep(300);
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
