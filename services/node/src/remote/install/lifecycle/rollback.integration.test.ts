import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { planRollback, renderActivateScript } from "../../host/index.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../../testing/host.js";
import { holdDatabase } from "../../testing/lock-holder.js";
import { NodeHealth } from "../health/index.js";
import { runStep, withInstallLock } from "../step/index.js";
import { olderLayout, releaseOf, serviceFiles } from "../testing/activation.js";
import {
  factsNow,
  helperA,
  helperB,
  planFor,
  PROFILE,
  ROOT,
  stageAndActivate,
  useLocalInstall,
} from "../testing/local-install.js";
import {
  activeRelease,
  NODE_HEALTH,
  upgradeWith,
  versionOf,
} from "../testing/upgrade.js";

import { rollbackRemoteNode } from "./rollback.js";

vi.setConfig({ testTimeout: 60_000 });
useLocalInstall();

/** The calls the probe makes on every command, which say nothing about a unit. */
const PROBE_CALL = /--version|is-system-running/u;

type Upgraded = Awaited<ReturnType<typeof upgradeWith>>;

const rollbackOf = () =>
  rollbackRemoteNode({ profile: PROFILE, root: ROOT }).pipe(
    Effect.provideService(NodeHealth, NODE_HEALTH),
  );

const sortedNames = async (directory: string): Promise<string[]> => {
  const names = await readdir(directory);
  return names.toSorted();
};

/** Everything a refused rollback must leave as it found it, down to the bytes. */
const hostSnapshot = async (host: TestHome, upgraded: Upgraded) => {
  const calls = await readFile(join(host.home, "systemctl.log"), "utf8").catch(
    () => "",
  );
  const { unitPath, workingDirectory } = upgraded.plan.service;
  return {
    calls: calls.split("\n").filter((call) => !PROBE_CALL.test(call)),
    database: await readFile(upgraded.path).catch(() => "none"),
    link: await readlink(join(host.home, ".maia", "current")),
    manifest: await readFile(join(host.home, ".maia", "install.json"), "utf8"),
    root: await sortedNames(join(host.home, ".maia")),
    state: await sortedNames(upgraded.state).catch(() => []),
    unit: await readFile(unitPath, "utf8"),
    workingDirectory: await sortedNames(workingDirectory),
  };
};

/** The restore point the upgrade took. */
const markerOf = async (upgraded: Upgraded): Promise<string> => {
  const { workingDirectory } = upgraded.plan.service;
  const names = await readdir(workingDirectory);
  return join(
    workingDirectory,
    names.find((name) => name.startsWith(".restore-marker-")) ?? "none",
  );
};

const NOT_SHOWN = (good: string, reason: string) =>
  `Maia cannot show that the previous release ${good} opens this database: ${reason}. The rollback did not run and nothing was changed.`;

describe("a manual rollback after an update", () => {
  it("refuses, changing nothing, when the newer release migrated the database, and names the restore path", async () => {
    const host = await makeTestHome();
    try {
      const upgraded = await upgradeWith(host, { from: 80, to: 81 });
      const before = await hostSnapshot(host, upgraded);

      const failure = await runLocal(host, rollbackOf().pipe(Effect.flip));

      expect(failure.code).toBe("step_failed");
      expect(failure.message).toBe(
        `The database is at schema 81, and the previous release ${upgraded.good} last ran it at schema 80, so it would not start. The rollback did not run and nothing was changed.`,
      );
      expect(failure.remedy).toContain(
        `The backup of this update is ${upgraded.plan.service.workingDirectory}/state/maia/state/p/migration-backups/${upgraded.backup}.`,
      );
      expect(failure.remedy).toContain("never restores the database");
      expect(failure.remedy).toContain("'maia node update rollback <node>'");
      expect(await hostSnapshot(host, upgraded)).toEqual(before);
      expect(before.link.endsWith(upgraded.plan.release.id)).toBe(true);
      expect(versionOf(upgraded.path)).toBe(81);
    } finally {
      await removeTestHome(host);
    }
  });

  it("names the folder alone when the update left no backup", async () => {
    const host = await makeTestHome();
    try {
      const upgraded = await upgradeWith(host, { from: 80, to: 81 });
      await rm(join(upgraded.state, "migration-backups", upgraded.backup));

      const failure = await runLocal(host, rollbackOf().pipe(Effect.flip));

      expect(failure.message).toContain("so it would not start");
      expect(failure.remedy).toContain(
        `The migration backups are in ${upgraded.plan.service.workingDirectory}/state/maia/state/p/migration-backups/.`,
      );
    } finally {
      await removeTestHome(host);
    }
  });

  it("switches the release when the schema did not change", async () => {
    const host = await makeTestHome();
    try {
      const upgraded = await upgradeWith(host, { from: 80 });

      const report = await runLocal(host, rollbackOf());

      expect(report.from).toBe(upgraded.plan.release.id);
      expect(report.to).toBe(upgraded.good);
      expect(await activeRelease(host)).toBe(upgraded.good);
    } finally {
      await removeTestHome(host);
    }
  });

  it("switches the release once the backup was restored, so the schema matches again", async () => {
    const host = await makeTestHome();
    try {
      const upgraded = await upgradeWith(host, { from: 80, to: 81 });
      await copyFile(
        join(upgraded.state, "migration-backups", upgraded.backup),
        upgraded.path,
      );
      expect(versionOf(upgraded.path)).toBe(80);

      const report = await runLocal(host, rollbackOf());

      expect(report.to).toBe(upgraded.good);
      expect(await activeRelease(host)).toBe(upgraded.good);
    } finally {
      await removeTestHome(host);
    }
  });

  it("switches the release when no database exists", async () => {
    const host = await makeTestHome();
    try {
      const upgraded = await upgradeWith(host);

      const report = await runLocal(host, rollbackOf());

      expect(report.to).toBe(upgraded.good);
      expect(await activeRelease(host)).toBe(upgraded.good);
    } finally {
      await removeTestHome(host);
    }
  });

  const MISSING_POINT =
    "the restore point the last install left is missing or incomplete";

  it.each<[string, (upgraded: Upgraded) => Promise<void>, string]>([
    [
      "no restore point",
      async (upgraded) => {
        await rm(await markerOf(upgraded));
      },
      MISSING_POINT,
    ],
    [
      "a restore point without its end line",
      async (upgraded) => {
        const marker = await markerOf(upgraded);
        const text = await readFile(marker, "utf8");
        await writeFile(
          marker,
          text
            .split("\n")
            .filter((line) => line !== "end")
            .join("\n"),
        );
      },
      MISSING_POINT,
    ],
    [
      "two profile databases",
      async (upgraded) => {
        const other = join(
          upgraded.plan.service.workingDirectory,
          "state/maia/state/q",
        );
        await mkdir(other, { recursive: true });
        versionOf(join(other, "maia.sqlite"), 80);
      },
      "more than one profile database exists",
    ],
    [
      "a database whose version does not answer",
      async (upgraded) => {
        await writeFile(upgraded.path, "not a database");
      },
      "the schema version of the database, now or at the restore point, did not answer",
    ],
  ])("refuses, changing nothing, with %s", async (_label, tamper, reason) => {
    const host = await makeTestHome();
    try {
      const upgraded = await upgradeWith(host, { from: 80, to: 81 });
      await tamper(upgraded);
      const before = await hostSnapshot(host, upgraded);

      const failure = await runLocal(host, rollbackOf().pipe(Effect.flip));

      expect(failure.code).toBe("step_failed");
      expect(failure.message).toBe(NOT_SHOWN(upgraded.good, reason));
      expect(failure.remedy).toContain("never restores the database");
      expect(await hostSnapshot(host, upgraded)).toEqual(before);
    } finally {
      await removeTestHome(host);
    }
  });

  it("refuses when the database stays locked through the whole bound", async () => {
    const host = await makeTestHome();
    try {
      const upgraded = await upgradeWith(host, { from: 80, to: 81 });

      const { after, before, refused } = await runLocal(
        host,
        Effect.scoped(
          Effect.gen(function* () {
            const holder = yield* holdDatabase(upgraded.path);
            const held = yield* Effect.promise(() =>
              hostSnapshot(host, upgraded),
            );
            const failure = yield* rollbackOf().pipe(Effect.flip);
            const kept = yield* Effect.promise(() =>
              hostSnapshot(host, upgraded),
            );
            yield* holder.release;
            return { after: kept, before: held, refused: failure };
          }),
        ),
      );

      expect(refused.message).toBe(
        NOT_SHOWN(
          upgraded.good,
          "the schema version of the database, now or at the restore point, did not answer",
        ),
      );
      expect(after).toEqual(before);
    } finally {
      await removeTestHome(host);
    }
  });
});

describe("atomic activation on a local host", () => {
  it("rolls back a legacy install to the previous release when the departing directory is gone", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          yield* stageAndActivate(second);
          yield* Effect.promise(async () => {
            await olderLayout(fresh.home, second);
            await rm(second.release.directory, {
              force: true,
              recursive: true,
            });
          });
          const rollback = planRollback(yield* factsNow());
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          const manifest = yield* Effect.promise(() =>
            readFile(join(fresh.home, ".maia", "install.json"), "utf8"),
          );
          yield* withInstallLock(
            { probedManifest: manifest.trimEnd(), root: second.root },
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
          expect(releaseOf(back.unit, back.link)).toBe(first.release.id);
          expect(releaseOf(back.bridge, back.link)).toBe(first.release.id);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("rolls back to the previous release without writing into the departing one", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          yield* stageAndActivate(second);
          yield* Effect.promise(() =>
            rm(second.release.directory, { force: true, recursive: true }),
          );
          const rollback = planRollback(yield* factsNow());
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          const manifest = yield* Effect.promise(() =>
            readFile(join(fresh.home, ".maia", "install.json"), "utf8"),
          );
          yield* withInstallLock(
            { probedManifest: manifest.trimEnd(), root: second.root },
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
          expect(
            yield* Effect.promise(() =>
              readdir(join(fresh.home, ".maia", "versions")),
            ),
          ).not.toContain(second.release.id);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });
});
