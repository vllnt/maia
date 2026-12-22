import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { type InstallPlan, unreadableManifest } from "../host/index.js";

import { rollbackRemoteNode, uninstallRemoteNode } from "./lifecycle/index.js";
import { activateRelease } from "./release.js";
import { uploadRelease, verifyRelease } from "./staging.js";
import { withInstallLock } from "./step/index.js";
import {
  helperA,
  helperC,
  helperD,
  home,
  lockOf,
  maiaVersion,
  nodeCalls,
  planFor,
  PROFILE,
  resetSystemctlLog,
  ROOT,
  rootPath,
  run,
  runWith,
  stageAndActivate,
  SYMBOLIC_LINK,
  UNIT,
  useLocalInstall,
} from "./testing/local-install.js";
import { installBaseline } from "./testing/upgrade.js";

vi.setConfig({ testTimeout: 60_000 });
useLocalInstall();

let baseline: InstallPlan | undefined;

// Start where pruning leaves the host. A filtered uninstall run may skip the retry suite.
const installedHost = async () => {
  if (baseline !== undefined) return baseline;
  const first = await installBaseline(home);
  const third = await run(planFor(helperC));
  await run(stageAndActivate(third));
  baseline = first;
  return first;
};

describe("remote install steps on a local host", () => {
  beforeAll(async () => {
    await installedHost();
  }, 60_000);

  it("restarts on a retry when a failure followed the unit write, and says why in Maia's words", async () => {
    const plan = await run(planFor(helperD));
    // The unit text is static, so a missing unit makes the run write it and mark a restart.
    await rm(plan.service.unitPath, { force: true });
    const secret = "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private";
    const failed = await runWith(
      { ["MAIA_FAKE_DETAIL"]: secret, ["MAIA_FAKE_FAIL"]: "daemon-reload" },
      stageAndActivate(plan).pipe(Effect.flip),
    );
    expect(failed.detail).toBe("systemd could not reload its units.");
    expect(JSON.stringify(failed)).not.toMatch(
      /SECRET123|\/home\/maia|token=/u,
    );
    expect(await readdir(plan.service.workingDirectory)).toContain(
      ".restart-pending",
    );
    const retry = await run(planFor(helperD));
    await resetSystemctlLog();
    expect(
      await run(
        withInstallLock(lockOf(retry), (nonce) =>
          activateRelease(retry, nonce),
        ),
      ),
    ).toEqual({ changed: true, restarted: true });
    expect(await nodeCalls()).toContain(`--user restart ${UNIT}`);
    expect(await readdir(retry.service.workingDirectory)).not.toContain(
      ".restart-pending",
    );
  });

  it("refuses to take the lock when install.json changed since the probe", async () => {
    const plan = await run(planFor(helperA));
    const before = await readFile(join(rootPath(), "install.json"), "utf8");
    const changed = { ...JSON.parse(before), previous: undefined };
    await writeFile(
      join(rootPath(), "install.json"),
      `${JSON.stringify(changed)}\n`,
    );
    const error = await run(
      withInstallLock(lockOf(plan), () => Effect.void).pipe(Effect.flip),
    );
    expect(error.detail).toBe(
      "install.json changed since the probe; run the command again.",
    );
    expect(await readdir(rootPath())).not.toContain(".install-lock");
    await writeFile(join(rootPath(), "install.json"), before);
  });

  it("never overwrites a unit file Maia does not manage", async () => {
    const plan = await run(planFor(helperA));
    const original = await readFile(plan.service.unitPath, "utf8");
    const foreign = "[Service]\nExecStart=/bin/true\n";
    await writeFile(plan.service.unitPath, foreign);
    const launcher = await readFile(plan.service.launcherPath, "utf8");
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        activateRelease(plan, nonce),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe("The unit file has no Maia header.");
    expect(await readFile(plan.service.unitPath, "utf8")).toBe(foreign);
    expect(await readFile(plan.service.launcherPath, "utf8")).toBe(launcher);
    await writeFile(plan.service.unitPath, original);
  });

  it("never takes over a unit that serves another root", async () => {
    const plan = await run(planFor(helperA));
    const original = await readFile(plan.service.unitPath, "utf8");
    const elsewhere = original.replaceAll(
      `WorkingDirectory=${plan.service.workingDirectory}`,
      "WorkingDirectory=/home/other/.maia/profiles/dev-test",
    );
    await writeFile(plan.service.unitPath, elsewhere);
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        activateRelease(plan, nonce),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe("The unit file serves another Maia root.");
    expect(await readFile(plan.service.unitPath, "utf8")).toBe(elsewhere);
    await writeFile(plan.service.unitPath, original);
  });

  it("refuses a second install while the lock is held", async () => {
    const plan = await run(planFor(helperA));
    const error = await run(
      withInstallLock(lockOf(plan), () =>
        withInstallLock(lockOf(plan), () => Effect.void),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe(
      "Another install holds the install lock; remove it if no install is running.",
    );
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });
});

// These refusals supply their own CLI. Keep their staged releases for uninstall.
describe("remote install steps on a local host", () => {
  it("refuses a release whose CLI cannot run", async () => {
    const broken = join(home.home, "maia-broken");
    await writeFile(broken, "process.exit(3);\n");
    const plan = await run(planFor(helperA, broken));
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        uploadRelease(plan, nonce).pipe(
          Effect.andThen(verifyRelease(plan, nonce)),
        ),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe("The release's CLI launcher cannot run its CLI.");
  });

  it("refuses a release whose CLI reports another version", async () => {
    const other = join(home.home, "maia-other");
    await writeFile(
      other,
      'console.log(JSON.stringify({ ok: true, result: { command: "version", name: "maia", version: "sk-live-SECRET" } }));\n',
    );
    const plan = await run(planFor(helperA, other));
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        uploadRelease(plan, nonce).pipe(
          Effect.andThen(verifyRelease(plan, nonce)),
        ),
      ).pipe(Effect.flip),
    );
    expect(error.message).toBe(
      `The installed bin/maia does not report version ${maiaVersion}.`,
    );
    expect(JSON.stringify(error)).not.toContain("SECRET");
  });
});

describe("remote install steps on a local host", () => {
  let first: InstallPlan;

  beforeAll(async () => {
    first = await installedHost();
  }, 60_000);

  it("removes nothing while systemd does not answer or the unit still runs", async () => {
    const versions = await readdir(join(rootPath(), "versions"));
    const uninstall = uninstallRemoteNode({
      profile: PROFILE,
      purge: false,
      root: ROOT,
    }).pipe(Effect.flip);
    const down = await runWith({ ["MAIA_FAKE_SYSTEMD_DOWN"]: "1" }, uninstall);
    expect(down.detail).toBe(
      "The systemd user manager does not answer; nothing was removed.",
    );
    const running = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
      uninstall,
    );
    expect(running.detail).toBe(
      "The unit is not stopped; stop it before uninstalling.",
    );
    expect(await readdir(join(rootPath(), "versions"))).toEqual(versions);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });

  it("refuses to uninstall through a linked profile directory", async () => {
    const versions = await readdir(join(rootPath(), "versions"));
    const profile = join(rootPath(), "profiles", PROFILE);
    const moved = join(home.home, "profile-moved");
    await rename(profile, moved);
    await symlink(moved, profile);
    const error = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }).pipe(
        Effect.flip,
      ),
    );
    expect(error.detail).toBe(SYMBOLIC_LINK);
    expect(await readdir(moved)).toContain("bridge");
    expect(await readdir(join(rootPath(), "versions"))).toEqual(versions);
    await rm(profile);
    await rename(moved, profile);
  });

  it("refuses to uninstall through a linked versions directory", async () => {
    const versions = join(rootPath(), "versions");
    const moved = join(home.home, "versions-moved");
    await rename(versions, moved);
    await symlink(moved, versions);
    const error = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }).pipe(
        Effect.flip,
      ),
    );
    expect(error.detail).toBe(SYMBOLIC_LINK);
    const kept = await readdir(moved);
    expect(kept.length).toBeGreaterThan(0);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
    await rm(versions);
    await rename(moved, versions);
  });

  it("names the same recovery when rollback and uninstall cannot read install.json", async () => {
    const path = join(rootPath(), "install.json");
    const original = await readFile(path, "utf8");
    const versions = await readdir(join(rootPath(), "versions"));
    await writeFile(path, "{\n");
    try {
      const errors = await Promise.all([
        run(
          rollbackRemoteNode({ profile: PROFILE, root: ROOT }).pipe(
            Effect.flip,
          ),
        ),
        run(
          uninstallRemoteNode({
            profile: PROFILE,
            purge: false,
            root: ROOT,
          }).pipe(Effect.flip),
        ),
      ]);
      const { remedy } = unreadableManifest(errors[0].facts?.root ?? "");
      expect(remedy).toContain("--profile");
      expect(errors.map((error) => [error.code, error.remedy])).toEqual([
        ["not_installed", remedy],
        ["not_installed", remedy],
      ]);
      expect(await readdir(join(rootPath(), "versions"))).toEqual(versions);
    } finally {
      await writeFile(path, original);
    }
  });

  it("uninstalls what it installed and keeps the state and foreign files", async () => {
    const state = join(rootPath(), "profiles", PROFILE, "state", "maia");
    await mkdir(state, { recursive: true });
    await writeFile(join(state, "maia.sqlite"), "db");
    await writeFile(join(rootPath(), "auth.json"), "{}");
    await writeFile(join(rootPath(), "backup notes.txt"), "kept");
    await resetSystemctlLog();
    const report = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }),
    );
    expect(report.removed).toEqual(
      expect.arrayContaining([
        first.service.unitPath,
        `versions/${first.release.id}`,
        `runtime/${first.runtime.id}`,
      ]),
    );
    expect(report.remaining.toSorted()).toEqual([
      "2 other items",
      "install.json",
      "profiles",
    ]);
    await expect(lstat(first.service.unitPath)).rejects.toThrow();
    expect(await readFile(join(state, "maia.sqlite"), "utf8")).toBe("db");
    expect(
      JSON.parse(await readFile(join(rootPath(), "install.json"), "utf8")),
    ).toEqual({
      createdRoot: true,
      profile: PROFILE,
      releases: [],
      schema: "maia.remote-install/v1",
      unit: UNIT,
    });
    expect(await nodeCalls()).toEqual(
      expect.arrayContaining([
        `--user disable --now ${UNIT}`,
        "--user daemon-reload",
      ]),
    );
  });

  it("adopts the kept state, then purges it and leaves foreign files", async () => {
    const plan = await run(planFor(helperA));
    expect(plan.mode).toBe("install");
    await run(stageAndActivate(plan));
    const report = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: true, root: ROOT }),
    );
    expect(report.removed).toContain(plan.service.workingDirectory);
    expect(report.remaining).toEqual(["2 other items"]);
  });

  it("refuses to follow a symbolic link the manifest names", async () => {
    await rm(join(rootPath(), "auth.json"));
    await rm(join(rootPath(), "backup notes.txt"));
    const outside = join(home.home, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "keep"), "keep");
    const plan = await run(planFor(helperA));
    await run(stageAndActivate(plan));
    await rm(plan.release.directory, { recursive: true });
    await symlink(outside, plan.release.directory);
    const error = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: true, root: ROOT }).pipe(
        Effect.flip,
      ),
    );
    expect(error.detail).toBe(SYMBOLIC_LINK);
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("keep");
  });
});
