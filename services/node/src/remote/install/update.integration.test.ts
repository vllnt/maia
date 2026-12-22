import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  type InstallPlan,
  planRollback,
  renderActivateScript,
} from "../host/index.js";
import {
  guardDatabase,
  makeTestHome,
  removeTestHome,
  runLocal,
} from "../testing/host.js";

import { rollbackRemoteNode } from "./lifecycle/index.js";
import { pauseUpdates, resumeUpdates } from "./pause/index.js";
import { activateRelease, pruneReleases } from "./release.js";
import { uploadRelease, verifyRelease } from "./staging.js";
import { runStep, withInstallLock } from "./step/index.js";
import {
  factsNow,
  helperB,
  helperC,
  home,
  linkedRelease,
  LOCK_DIRECTORY,
  lockOf,
  NEVER_PAUSED,
  nodeCalls,
  planFor,
  PROFILE,
  readManifest,
  resetSystemctlLog,
  ROOT,
  rootPath,
  run,
  runWith,
  useLocalInstall,
} from "./testing/local-install.js";
import {
  type HealthScript,
  upgradeOnFreshHome,
  withHealth,
} from "./testing/scripted-health.js";
import { installBaseline } from "./testing/upgrade.js";
import { applyWithRollback } from "./update.js";

vi.setConfig({ testTimeout: 60_000 });
useLocalInstall();

/** The whole install under one lock, as installRemoteNode runs it. */
const installAndPrune = (plan: InstallPlan) =>
  withInstallLock(lockOf(plan), (nonce) =>
    uploadRelease(plan, nonce).pipe(
      Effect.andThen(verifyRelease(plan, nonce)),
      Effect.andThen(activateRelease(plan, nonce)),
      Effect.andThen(Effect.promise(readManifest)),
      Effect.flatMap((active: unknown) =>
        pruneReleases(plan, nonce).pipe(
          Effect.map((pruned) => ({ active, pruned })),
        ),
      ),
    ),
  );

describe("remote install steps on a local host", () => {
  let first: InstallPlan;

  // Keep the upgrade, rollback and pruning sequence on one installed host.
  beforeAll(async () => {
    first = await installBaseline(home);
  }, 60_000);

  it("upgrades with the previous release kept, then rolls back to it", async () => {
    const second = await run(planFor(helperB));
    expect(second.mode).toBe("upgrade");
    expect(second.runtime.upload).toBe(false);
    const { pruned } = await run(installAndPrune(second));
    expect(pruned).toEqual([]);
    const facts = await run(factsNow());
    const rollback = planRollback(facts);
    if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
    expect(rollback.manifest.active).toBe(first.release.id);
    const intact = await guardDatabase(second.service.workingDirectory);
    await run(
      withInstallLock(
        { probedManifest: facts.manifest ?? "", root: second.root },
        (nonce) =>
          runStep(
            "Rollback",
            renderActivateScript({
              description: "rollback",
              manifest: rollback.manifest,
              nonce,
              root: second.root,
              service: rollback.service,
            }),
          ),
      ),
    );
    expect(await linkedRelease()).toBe(first.release.id);
    await intact();
  });

  it("rolls an upgrade back when the new release does not become ready", async () => {
    const before = await readFile(join(rootPath(), "install.json"), "utf8");
    const active = (JSON.parse(before) as { active: string }).active;
    const plan = await run(planFor(helperC));
    expect(plan.mode).toBe("upgrade");
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "failed" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(Effect.flip),
    );
    expect(failure.code).toBe("not_ready");
    expect(failure.detail).toContain("Automatic rollback also failed");
    expect(await linkedRelease()).toBe(active);
    expect(await readManifest()).toMatchObject({ active });
  });

  it("does not roll back a fresh install whose restart fails", async () => {
    const fresh = await makeTestHome();
    try {
      const failing = {
        ...fresh,
        environment: { ...fresh.environment, ["MAIA_FAKE_FAIL"]: "restart" },
      };
      const failure = await runLocal(
        failing,
        Effect.gen(function* () {
          const plan = yield* planFor(helperC);
          expect(plan.mode).toBe("install");
          return yield* Effect.flip(
            applyWithRollback(ROOT, plan, NEVER_PAUSED()),
          );
        }),
      );
      expect(failure.code).toBe("not_ready");
      expect(failure.detail ?? "").not.toContain("rollback");
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("returns to a healthy previous release under the install lock when the new one is not ready", async () => {
    const before = (await readManifest()) as { active: string };
    const plan = await run(planFor(helperC));
    const script: HealthScript = { bad: plan.release.id, checks: [] };
    const failure = await run(
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(
        withHealth(script),
        Effect.flip,
      ),
    );
    expect(failure.code).toBe("rolled_back");
    expect(await linkedRelease()).toBe(before.active);
    // The unit and the bridge still start the entry point the link names.
    expect(await readFile(plan.service.unitPath, "utf8")).toContain(
      `${rootPath()}/current/launch --desktop`,
    );
    const manifest = (await readManifest()) as Record<string, unknown>;
    expect(manifest.active).toBe(before.active);
    // The new release failed its check, then the old one passed it, each with the lock in place.
    const held =
      "Another install holds the install lock; remove it if no install is running.";
    expect(script.checks).toEqual([
      { intruder: held, locked: true, names: plan.release.id },
      { intruder: held, locked: true, names: before.active },
    ]);
    expect(await readdir(rootPath())).not.toContain(LOCK_DIRECTORY);
  });

  it("returns to a healthy previous release when a live Session does not come back", async () => {
    const before = (await readManifest()) as { active: string };
    const plan = await run(planFor(helperC));
    const script: HealthScript = {
      checks: [],
      lost: "session_gone",
      sessions: ["session_gone"],
    };
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(
        withHealth(script),
        Effect.flip,
      ),
    );
    expect(failure.code).toBe("rolled_back");
    expect(failure.detail).toContain("session_gone is no longer alive");
    expect(failure.detail?.match(/session_gone/gu)).toHaveLength(1);
    expect(failure.remedy).toBeUndefined();
    expect(await linkedRelease()).toBe(before.active);
    expect(await readManifest()).toMatchObject({ active: before.active });
    expect(script.checks.map((check) => check.names)).toEqual([
      plan.release.id,
      before.active,
    ]);
  });

  it("names a Session that is still missing after a rollback", async () => {
    const { after, before, failure } = await upgradeOnFreshHome({
      checks: [],
      lost: "session_gone",
      lostAgain: true,
      sessions: ["session_gone"],
    });
    expect(failure?.code).toBe("rolled_back");
    expect(
      failure?.detail?.match(/session_gone is no longer alive/gu),
    ).toHaveLength(2);
    expect(failure?.remedy).toContain("maia session resume");
    expect(after).toBe(before);
  });

  it("keeps the new release while a live Session is still recovering", async () => {
    const { after, checks, plan, result } = await upgradeOnFreshHome({
      checks: [],
      recoveringReads: 2,
      sessions: ["session_slow"],
    });
    expect(result._tag).toBe("Success");
    expect(after).toBe(`versions/${plan.release.id}`);
    expect(checks.map((check) => check.names)).toEqual([plan.release.id]);
  });

  it("keeps a release that would not survive a reboot when every Session is back", async () => {
    const { after, failure, plan } = await upgradeOnFreshHome(
      { checks: [], sessions: ["session_kept"] },
      true,
    );
    expect(failure?.code).toBe("reboot_unsafe");
    expect(failure?.remedy).not.toMatch(/rollback/iu);
    expect(after).toBe(`versions/${plan.release.id}`);
  });

  it("rolls back a lost Session even when the release would also not survive a reboot", async () => {
    const { after, before, failure } = await upgradeOnFreshHome(
      { checks: [], lost: "session_gone", sessions: ["session_gone"] },
      true,
    );
    expect(failure?.code).toBe("rolled_back");
    expect(after).toBe(before);
  });

  it("stops an upgrade before the swap when the running Node cannot be drained", async () => {
    const before = await linkedRelease();
    const plan = await run(planFor(helperC));
    expect(plan.mode).toBe("upgrade");
    await resetSystemctlLog();
    // The unit runs a stand-in release, so the default drain finds no Node to open.
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(Effect.flip),
    );
    expect(failure.code).toBe("step_failed");
    expect(await linkedRelease()).toBe(before);
    const calls = await nodeCalls();
    expect(calls.filter((call) => call.includes("restart"))).toEqual([]);
  });

  it("treats a restart that fails after the swap as a failed release", async () => {
    const plan = await run(planFor(helperC));
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "inactive", ["MAIA_FAKE_FAIL"]: "restart" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(Effect.flip),
    );
    expect(failure.code).toBe("not_ready");
    expect(failure.detail).toContain("Automatic rollback also failed");
  });

  it("refuses to roll back from a release that is not the active one", async () => {
    const failure = await run(
      rollbackRemoteNode({
        expectActive: "0.0.0-not-active",
        profile: PROFILE,
        root: ROOT,
      }).pipe(Effect.flip),
    );
    expect(failure.code).toBe("not_installed");
    expect(failure.message).toContain("nothing to roll back from");
  });

  it("refuses a paused update before it changes the host", async () => {
    const before = await readFile(join(rootPath(), "install.json"), "utf8");
    const plan = await run(planFor(helperC));
    const flag = join(home.home, "update-paused");
    await run(pauseUpdates(flag, "bad canary"));
    try {
      const failure = await run(
        applyWithRollback(ROOT, plan, flag).pipe(Effect.flip),
      );
      expect(failure.code).toBe("paused");
      expect(failure.detail).toBe("bad canary");
      expect(await readFile(join(rootPath(), "install.json"), "utf8")).toBe(
        before,
      );
    } finally {
      await run(resumeUpdates(flag));
    }
  });

  it("takes the lock for a manifest written with a tab and a carriage return", async () => {
    const path = join(rootPath(), "install.json");
    const original = await readFile(path, "utf8");
    const spaced = `${JSON.stringify(JSON.parse(original), undefined, "\t").replaceAll("\n", "")}\r\n`;
    await writeFile(path, spaced);
    try {
      const facts = await run(factsNow());
      expect(facts.manifest).toBe(spaced.slice(0, -1));
      await run(
        withInstallLock(
          { probedManifest: facts.manifest ?? "", root: facts.root },
          () => Effect.void,
        ),
      );
    } finally {
      await writeFile(path, original);
    }
  });

  it("lists a dropped release until pruning removes it", async () => {
    const third = await run(planFor(helperC));
    expect(third.manifest.previous).toBe(first.release.id);
    expect(third.prune.releases).toHaveLength(1);
    const [dropped] = third.prune.releases;
    const { active, pruned } = await run(installAndPrune(third));
    expect(active).toEqual(third.activeManifest);
    expect(
      third.activeManifest.releases.map((release) => release.id),
    ).toContain(dropped);
    expect(pruned).toEqual([`versions/${dropped ?? ""}`]);
    expect(await readManifest()).toEqual(third.manifest);
    expect(await readdir(join(rootPath(), "versions"))).not.toContain(dropped);
  });
});
