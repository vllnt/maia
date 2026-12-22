import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { Effect } from "effect";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { type InstallPlan, MANAGED_HEADER } from "../../host/index.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../../testing/host.js";
import {
  activateOnly,
  helperA,
  home,
  planFor,
  PROFILE,
  ROOT,
  run,
  stageAndActivate,
  SYMBOLIC_LINK,
  UNIT,
  useLocalInstall,
} from "../testing/local-install.js";

import { uninstallRemoteNode } from "./uninstall.js";

vi.setConfig({ testTimeout: 60_000 });
useLocalInstall();

const HELPER_UNIT = "maia-helpers-dev-test.service";

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** What the fake systemctl keeps of a unit. */
const unitState = async (host: TestHome, unit: string) => ({
  active: await exists(join(host.home, ".fake-systemd", `${unit}.active`)),
  enabled: await exists(join(host.home, ".fake-systemd", `${unit}.enabled`)),
});

const callsOn = async (host: TestHome) => {
  const log = await readFile(join(host.home, "systemctl.log"), "utf8").catch(
    () => "",
  );
  return log.split("\n").filter((line) => line.length > 0);
};

/** The calls that name `unit` as their last word. */
const callsFor = async (host: TestHome, unit: string) => {
  const calls = await callsOn(host);
  return calls.filter((call) => call.endsWith(` ${unit}`));
};

const clearCalls = (host: TestHome) =>
  writeFile(join(host.home, "systemctl.log"), "");

/** A fresh plan for the installed release. */
const replan = () => run(planFor(helperA));

const reactivate = async () => {
  const plan = await replan();
  await clearCalls(home);
  return run(stageAndActivate(plan));
};

/** Runs the activation alone and returns how it failed, with the calls cleared first. */
const activationFailure = async () => {
  const plan = await replan();
  await clearCalls(home);
  return run(activateOnly(plan).pipe(Effect.flip));
};

describe("two units on a local host", () => {
  let service: InstallPlan["service"];
  let unitText: string;
  let helperText: string;

  beforeAll(async () => {
    const plan = await run(planFor(helperA));
    service = plan.service;
    await clearCalls(home);
    expect(await run(stageAndActivate(plan))).toEqual({
      changed: true,
      restarted: true,
    });
    unitText = await readFile(service.unitPath, "utf8");
    helperText = await readFile(service.helperUnitPath, "utf8");
  });

  it("installs both units, enables and starts the helper unit before it restarts the Node", async () => {
    expect(service.unitName).toBe(UNIT);
    expect(service.helperUnitName).toBe(HELPER_UNIT);
    expect(helperText.split("\n")[0]).toBe(MANAGED_HEADER);
    expect(helperText).toContain("ExecStart=/bin/sleep infinity");
    expect(helperText).toContain("KillMode=control-group");
    expect(unitText).toContain("KillMode=mixed");
    const files = await readdir(dirname(service.unitPath));
    expect(files.toSorted()).toEqual([HELPER_UNIT, UNIT]);
    expect(await unitState(home, UNIT)).toEqual({
      active: true,
      enabled: true,
    });
    expect(await unitState(home, HELPER_UNIT)).toEqual({
      active: true,
      enabled: true,
    });
    expect(await callsOn(home)).toEqual([
      "--user daemon-reload",
      `--user is-enabled --quiet ${HELPER_UNIT}`,
      `--user enable ${HELPER_UNIT}`,
      `--user is-active --quiet ${HELPER_UNIT}`,
      `--user reset-failed ${HELPER_UNIT}`,
      `--user start ${HELPER_UNIT}`,
      `--user is-enabled --quiet ${UNIT}`,
      `--user enable ${UNIT}`,
      `--user reset-failed ${UNIT}`,
      `--user restart ${UNIT}`,
    ]);
  });

  it("restarts the Node and leaves the running helper unit alone", async () => {
    await writeFile(join(service.workingDirectory, ".restart-pending"), "");
    expect(await reactivate()).toEqual({ changed: false, restarted: true });
    expect(await callsFor(home, UNIT)).toContain(`--user restart ${UNIT}`);
    expect(await callsFor(home, HELPER_UNIT)).toEqual([
      `--user is-enabled --quiet ${HELPER_UNIT}`,
      `--user is-active --quiet ${HELPER_UNIT}`,
    ]);
    expect(await unitState(home, HELPER_UNIT)).toEqual({
      active: true,
      enabled: true,
    });
  });

  it("rewrites a changed helper unit without restarting the Node or the helper unit", async () => {
    await writeFile(
      service.helperUnitPath,
      helperText.replace("helpers", "stale helpers"),
    );
    expect(await reactivate()).toEqual({ changed: false, restarted: false });
    expect(await readFile(service.helperUnitPath, "utf8")).toBe(helperText);
    const calls = await callsOn(home);
    expect(calls).toContain("--user daemon-reload");
    expect(calls.filter((call) => /restart|stop|start/u.test(call))).toEqual(
      [],
    );
  });

  it("starts a helper unit that is not running and leaves the Node alone", async () => {
    await rm(join(home.home, ".fake-systemd", `${HELPER_UNIT}.active`));
    expect(await reactivate()).toEqual({ changed: false, restarted: false });
    expect(await callsFor(home, HELPER_UNIT)).toEqual([
      `--user is-enabled --quiet ${HELPER_UNIT}`,
      `--user is-active --quiet ${HELPER_UNIT}`,
      `--user reset-failed ${HELPER_UNIT}`,
      `--user start ${HELPER_UNIT}`,
    ]);
    expect(await unitState(home, HELPER_UNIT)).toEqual({
      active: true,
      enabled: true,
    });
    expect(await callsFor(home, UNIT)).not.toContain(`--user restart ${UNIT}`);
  });

  it("fails before it changes the Node unit when it cannot write the helper unit", async () => {
    // A Node unit that differs from Maia's text, so a write of it would show.
    const stale = `${unitText}# stale\n`;
    await writeFile(service.unitPath, stale);
    // A directory where the helper unit's staging file belongs: removing it fails.
    const staging = join(dirname(service.unitPath), `.${HELPER_UNIT}.maia-new`);
    await mkdir(staging);
    try {
      const plan = await replan();
      await clearCalls(home);
      const error = await run(stageAndActivate(plan).pipe(Effect.flip));
      expect(error.code).toBe("step_failed");
      expect(await readFile(service.unitPath, "utf8")).toBe(stale);
      expect(await readdir(service.workingDirectory)).not.toContain(
        ".restart-pending",
      );
      expect(await callsOn(home)).toEqual([]);
    } finally {
      await rm(staging, { recursive: true });
      await writeFile(service.unitPath, unitText);
    }
  });

  it.each<[string, (text: string) => string, string]>([
    [
      "a helper unit file without the Maia header",
      () => "[Service]\nExecStart=/bin/true\n",
      "The unit file has no Maia header.",
    ],
    [
      "a helper unit that serves another root",
      (text) =>
        text.replace(
          /^WorkingDirectory=.*$/mu,
          "WorkingDirectory=/home/other/.maia/profiles/dev-test",
        ),
      "The unit file serves another Maia root.",
    ],
  ])("refuses %s and changes nothing", async (_label, plant, detail) => {
    const planted = plant(helperText);
    await writeFile(service.helperUnitPath, planted);
    const launcher = await readFile(service.launcherPath, "utf8");
    try {
      const error = await activationFailure();
      expect(error.detail).toBe(detail);
      expect(await readFile(service.helperUnitPath, "utf8")).toBe(planted);
      expect(await readFile(service.unitPath, "utf8")).toBe(unitText);
      expect(await readFile(service.launcherPath, "utf8")).toBe(launcher);
      expect(await callsOn(home)).toEqual([]);
    } finally {
      await writeFile(service.helperUnitPath, helperText);
    }
  });

  it("never follows a link planted where the helper unit belongs", async () => {
    const elsewhere = join(home.home, "elsewhere-helper-unit");
    await writeFile(elsewhere, helperText);
    await rm(service.helperUnitPath);
    await symlink(elsewhere, service.helperUnitPath);
    try {
      const error = await activationFailure();
      expect(error.detail).toBe(SYMBOLIC_LINK);
      expect(await readFile(elsewhere, "utf8")).toBe(helperText);
      expect(await readFile(service.unitPath, "utf8")).toBe(unitText);
      expect(await callsOn(home)).toEqual([]);
    } finally {
      await rm(service.helperUnitPath);
      await writeFile(service.helperUnitPath, helperText);
    }
  });

  it("stops the helper unit with the Node unit on an uninstall, the Node first, and removes both files", async () => {
    await clearCalls(home);
    const report = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }),
    );
    expect(report.removed).toEqual(
      expect.arrayContaining([service.unitPath, service.helperUnitPath]),
    );
    const calls = await callsOn(home);
    expect(calls.filter((call) => call.includes("disable --now"))).toEqual([
      `--user disable --now ${UNIT}`,
      `--user disable --now ${HELPER_UNIT}`,
    ]);
    const stopped = { active: false, enabled: false };
    expect(await unitState(home, UNIT)).toEqual(stopped);
    expect(await unitState(home, HELPER_UNIT)).toEqual(stopped);
    expect(await exists(service.unitPath)).toBe(false);
    expect(await exists(service.helperUnitPath)).toBe(false);
  });

  it("uninstalls an install from before the helper unit without stopping or removing one", async () => {
    const older = await makeTestHome();
    try {
      const plan = await runLocal(older, planFor(helperA));
      await runLocal(older, stageAndActivate(plan));
      await rm(plan.service.helperUnitPath);
      await Promise.all(
        ["active", "enabled"].map((state) =>
          rm(join(older.home, ".fake-systemd", `${HELPER_UNIT}.${state}`)),
        ),
      );
      await clearCalls(older);
      const report = await runLocal(
        older,
        uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }),
      );
      expect(report.removed).toContain(plan.service.unitPath);
      expect(report.removed).not.toContain(plan.service.helperUnitPath);
      const helperCalls = await callsFor(older, HELPER_UNIT);
      expect(helperCalls.filter((call) => /disable|stop/u.test(call))).toEqual(
        [],
      );
      expect(await callsFor(older, UNIT)).toContain(
        `--user disable --now ${UNIT}`,
      );
    } finally {
      await removeTestHome(older);
    }
  });
});
