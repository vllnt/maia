import {
  lstat,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  currentManifest,
  planInstall,
  planRollback,
  renderActivateScript,
} from "../host/index.js";
import { makeTestHome, removeTestHome, runLocal } from "../testing/host.js";

import { uploadRelease, verifyRelease } from "./staging.js";
import { runStep, withInstallLock } from "./step/index.js";
import {
  activationOf,
  interruptAt,
  olderLayout,
  releaseOf,
  restartCalls,
  retryAfterCut,
  serviceFiles,
} from "./testing/activation.js";
import {
  artifactsWith,
  factsNow,
  helperA,
  helperB,
  helperC,
  LOCK_DIRECTORY,
  lockOf,
  planFor,
  PROFILE,
  run,
  stageAndActivate,
  useLocalInstall,
} from "./testing/local-install.js";

vi.setConfig({ testTimeout: 60_000 });
useLocalInstall();

describe("atomic activation on a local host", () => {
  it("changes nothing the service reads before the rename, and only the link after it", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          expect(second.mode).toBe("upgrade");
          const old = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          const unitStat = yield* Effect.promise(() =>
            lstat(second.service.unitPath),
          );
          yield* interruptAt(second, fresh.home, (cut) => {
            const label = `after: ${cut.after}`;
            // Before the rename nothing the service reads changes; after it, the link changes.
            expect(cut.files.bridge, label).toBe(old.bridge);
            expect(cut.files.unit, label).toBe(old.unit);
            expect(cut.files.link, label).toBe(
              cut.renamed ? `versions/${second.release.id}` : old.link,
            );
          });
          const retried = yield* planFor(helperB);
          yield* stageAndActivate(retried);
          const now = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(now.link).toBe(`versions/${second.release.id}`);
          expect(JSON.parse(now.manifest)).toMatchObject({
            active: second.release.id,
            previous: first.release.id,
          });
          expect(now.unit).toBe(old.unit);
          expect(now.bridge).toBe(old.bridge);
          expect(
            (yield* Effect.promise(() => lstat(second.service.unitPath)))
              .mtimeMs,
          ).toBe(unitStat.mtimeMs);
          const rollback = planRollback(yield* factsNow());
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          yield* withInstallLock(
            { probedManifest: now.manifest.trimEnd(), root: second.root },
            (nonce) =>
              runStep(
                "Rollback",
                renderActivateScript({
                  description: `Maia Node ${PROFILE}`,
                  manifest: rollback.manifest,
                  nonce,
                  root: second.root,
                  service: rollback.service,
                }),
              ),
          );
          const back = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(back.link).toBe(`versions/${first.release.id}`);
          expect(back.unit).toBe(old.unit);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  }, 120_000);

  it("moves an install of the older layout to the link without a window where the entry points name nothing", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          yield* Effect.promise(() => olderLayout(fresh.home, first));
          const facts = yield* factsNow();
          expect(facts.current).toBeUndefined();
          expect(facts.unit.path).toBe(
            first.service.environment.find(([name]) => name === "PATH")?.[1],
          );
          const second = yield* planFor(helperB);
          expect(second.running?.id).toBe(first.release.id);
          // At every interruption the bridge and the unit reach the same release,
          // the one that runs until the final rename.
          yield* interruptAt(second, fresh.home, (cut) => {
            const label = `after: ${cut.after}`;
            const bridge = releaseOf(cut.files.bridge, cut.files.link);
            expect(bridge, label).toBe(
              releaseOf(cut.files.unit, cut.files.link),
            );
            expect(bridge, label).toBe(
              cut.renamed ? second.release.id : first.release.id,
            );
          });
          const restartsBefore = yield* Effect.promise(() =>
            restartCalls(fresh.home),
          );
          // The next install completes it and restarts the Node once.
          yield* stageAndActivate(yield* planFor(helperB));
          expect(
            (yield* Effect.promise(() => restartCalls(fresh.home))) -
              restartsBefore,
          ).toBe(1);
          const now = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(now.link).toBe(`versions/${second.release.id}`);
          expect(now.unit).toContain("ExecStart=");
          expect(now.unit).toContain("/current/launch --desktop");
          expect(now.unit).not.toContain("Environment=PATH");
          const migrated = yield* factsNow();
          expect(migrated.current).toBe(second.release.id);
          expect(migrated.unit.path).toBe(
            second.service.environment.find(([name]) => name === "PATH")?.[1],
          );
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  }, 120_000);

  it("reads the link's release as active when an interruption leaves install.json one write behind, and reconciles it on the next install", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          // Cut after the rename of `current`, before the write of install.json.
          yield* withInstallLock(lockOf(second), (nonce) =>
            Effect.gen(function* () {
              yield* uploadRelease(second, nonce);
              yield* verifyRelease(second, nonce);
              const { lines } = activationOf(second, nonce);
              const manifest = lines.findIndex((line) =>
                line.includes(
                  '"$root/install.json.maia-new" "$root/install.json"',
                ),
              );
              yield* runStep("Cut", lines.slice(0, manifest).join("\n"));
            }),
          );
          const stale = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(stale.link).toBe(`versions/${second.release.id}`);
          expect(JSON.parse(stale.manifest)).toMatchObject({
            active: first.release.id,
          });
          // The probe takes the link's release as active, with the old one as previous.
          const facts = yield* factsNow();
          expect(currentManifest(facts)).toMatchObject({
            active: second.release.id,
            previous: first.release.id,
          });
          // Rollback returns to the old release; a later install prunes the old one, never the running one.
          const rollback = planRollback(facts);
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          expect(rollback.manifest).toMatchObject({
            active: first.release.id,
            previous: second.release.id,
          });
          const third = yield* planFor(helperC);
          expect(third.manifest.previous).toBe(second.release.id);
          expect(third.prune.releases).toEqual([first.release.id]);
          // The next install writes install.json to match the link.
          yield* stageAndActivate(yield* planFor(helperB));
          expect(
            JSON.parse(
              (yield* Effect.promise(() => serviceFiles(fresh.home, second)))
                .manifest,
            ),
          ).toMatchObject({
            active: second.release.id,
            previous: first.release.id,
          });
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  }, 120_000);

  it("reloads systemd before the switch on a retry after an interruption around the unit rename", async () => {
    // Independent cases: each cuts a fresh legacy migration, then retries it from a fresh plan.
    const cases = [
      'mv -f "$unit_dir/.$unit.maia-new" "$unit_path"',
      'mv -f "$launcher.maia-new" "$launcher"',
    ];
    const results = await Promise.all(cases.map(retryAfterCut));
    results.forEach((result) => {
      // The retry reloads while `current` still names the release that runs.
      expect(result.reloads).toEqual([result.before]);
      expect(result.after).toBe(result.link);
    });
  });

  it("refuses at activation a link that turned unknown after the plan, and leaves the entry points alone", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          yield* stageAndActivate(yield* planFor(helperA));
          const root = join(fresh.home, ".maia");
          const second = yield* planFor(helperB);
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink("versions/ghost", join(root, "current"));
          });
          const before = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          const error = yield* stageAndActivate(second).pipe(Effect.flip);
          expect(error.detail).toContain(
            "names a release this install does not know",
          );
          // Staging already listed the new release in install.json; the recheck guards the entry points and the link.
          const { manifest: _staged, ...after } = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          const { manifest: _listed, ...unchanged } = before;
          expect(after).toEqual(unchanged);
          expect(before.link).toBe("versions/ghost");
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("plans nothing when the current link or the previous release is not in the ledger", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const root = join(fresh.home, ".maia");
          const ledger = join(root, "install.json");
          const before = yield* Effect.promise(() => readFile(ledger, "utf8"));
          const versions = yield* Effect.promise(() =>
            readdir(join(root, "versions")),
          );
          const blockersFor = (helper: string) =>
            Effect.gen(function* () {
              const outcome = planInstall({
                artifacts: yield* artifactsWith(helper),
                facts: yield* factsNow(),
                request: { host: "local", keepReleases: 2, profile: PROFILE },
              });
              return outcome._tag === "Blocked" ? outcome.blockers : [];
            });
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink("versions/ghost", join(root, "current"));
          });
          const [unknown] = yield* blockersFor(helperB);
          expect(unknown?.code).toBe("manifest_inconsistent");
          expect(unknown?.message).toContain(`it lists ${first.release.id}`);
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink("versions/ghost+", join(root, "current"));
          });
          const [odd] = yield* blockersFor(helperB);
          expect(odd?.code).toBe("manifest_inconsistent");
          expect(odd?.message).toContain("ghost+");
          expect(yield* Effect.promise(() => readFile(ledger, "utf8"))).toBe(
            before,
          );
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink(
              `versions/${first.release.id}`,
              join(root, "current"),
            );
            await writeFile(
              ledger,
              `${JSON.stringify({ ...JSON.parse(before), previous: "0.0.0-dddddddddddd" })}\n`,
            );
          });
          const [unlisted] = yield* blockersFor(helperB);
          expect(unlisted?.message).toContain(
            "previous release it does not list",
          );
          expect(
            yield* Effect.promise(() => readdir(join(root, "versions"))),
          ).toEqual(versions);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("flushes the manifest before its rename", async () => {
    const plan = await run(planFor(helperA));
    const { lines } = activationOf(plan, "a".repeat(32));
    const rename = lines.findIndex((line) =>
      line.includes('mv -f "$root/install.json.maia-new"'),
    );
    expect(rename).toBeGreaterThan(0);
    expect(lines[rename - 1]).toBe("sync");
  });

  it("releases everything the install lock created, so a second install on the same boot takes it", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          const root = join(fresh.home, ".maia");
          const held = yield* withInstallLock(lockOf(first), () =>
            Effect.promise(() => readdir(join(root, LOCK_DIRECTORY))),
          );
          expect(held).toEqual(["owner"]);
          expect(yield* Effect.promise(() => readdir(root))).not.toContain(
            LOCK_DIRECTORY,
          );
          // The first lock seeded install.json, so plan again from the new probe.
          yield* stageAndActivate(yield* planFor(helperA));
          expect(yield* Effect.promise(() => readdir(root))).not.toContain(
            LOCK_DIRECTORY,
          );
          const second = yield* planFor(helperB);
          yield* stageAndActivate(second);
          expect(
            yield* Effect.promise(() => readlink(join(root, "current"))),
          ).toBe(`versions/${second.release.id}`);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });
});
