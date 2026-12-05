import { spawnSync } from "node:child_process";
import { access, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { makeTestHome, removeTestHome, type TestHome } from "./host.js";

const THREE_HOURS_AGO = new Date(Date.now() - 3 * 60 * 60 * 1000);

/** The PID of a process that has already exited. */
const exitedPid = (): number => {
  const child = spawnSync(process.execPath, ["-e", "process.pid"]);
  return child.pid ?? 0;
};

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const homes: TestHome[] = [];
const left: string[] = [];

afterEach(async () => {
  await Promise.all([
    ...homes.splice(0).map(removeTestHome),
    ...left.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  ]);
});

/** A test HOME as a killed run leaves it: owned by `owner`, untouched since `since`. */
const leftHome = async (owner: number | undefined, since: Date) => {
  const made = await makeTestHome();
  left.push(made.home);
  const marker = join(made.home, "owner.pid");
  await (owner === undefined
    ? rm(marker, { force: true })
    : writeFile(marker, `${String(owner)}\n`));
  await utimes(made.home, since, since);
  return made.home;
};

const nextHome = async () => {
  homes.push(await makeTestHome());
};

describe("test HOME sweep", () => {
  it("removes a HOME a killed run left behind", async () => {
    const stale = await leftHome(exitedPid(), THREE_HOURS_AGO);
    await nextHome();
    expect(await exists(stale)).toBe(false);
  });

  it("keeps a HOME whose owner still runs, a recent one and one without an owner", async () => {
    const running = await leftHome(process.pid, THREE_HOURS_AGO);
    const recent = await leftHome(exitedPid(), new Date());
    const unowned = await leftHome(undefined, THREE_HOURS_AGO);
    await nextHome();
    expect(await exists(running)).toBe(true);
    expect(await exists(recent)).toBe(true);
    expect(await exists(unowned)).toBe(true);
  });

  it("never touches a name outside its prefix", async () => {
    const other = await mkdtemp("/tmp/maia-remote");
    left.push(other);
    await writeFile(join(other, "owner.pid"), `${String(exitedPid())}\n`);
    await utimes(other, THREE_HOURS_AGO, THREE_HOURS_AGO);
    await nextHome();
    expect(await exists(other)).toBe(true);
  });
});
