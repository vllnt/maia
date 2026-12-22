import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { runLocal } from "../../testing/host.js";
import { RemoteInstallError } from "../step/index.js";

import { afterRestore, restoreBeforeRollback } from "./restore.js";
import {
  addHelperUnit,
  BACKUP_ONE,
  backupWith,
  counter,
  databaseAt,
  expectUntouched,
  failure,
  home,
  keptFolders,
  linkCount,
  live,
  NONCE,
  restore,
  setup,
  stopCalls,
  stoppedUnits,
  takeMarker,
  useRestoreHome,
  valueAt,
  withFakeMv,
} from "./testing/install-root.js";

useRestoreHome();

describe("restoring the database on an automatic rollback", () => {
  it("fails closed, changing nothing, when the backup fails its integrity check", async () => {
    const install = await setup();
    await addHelperUnit(install);
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    const backup = join(install.state, "migration-backups", BACKUP_ONE);
    await writeFile(backup, "this is not a database".repeat(200));

    const error = await failure(install);

    expect(error.message).toContain("failed its integrity check");
    expect(error.remedy).toContain("The rollback did not run");
    expect(error.remedy).toMatch(/named rolled-back-\d{8}T\d{6}Z there/u);
    await expectUntouched(install, "migrated");
    // The helper unit stops after the copy passed its checks, so a copy that fails one leaves it running.
    expect(await stoppedUnits(install)).toEqual([install.service.unitName]);
  });

  it("fails closed, changing nothing, when the backup is at another schema version", async () => {
    const install = await setup();
    await addHelperUnit(install);
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "older", version: 79 });

    const error = await failure(install);

    expect(error.message).toContain("another schema version");
    await expectUntouched(install, "migrated");
    expect(await stoppedUnits(install)).toEqual([install.service.unitName]);
  });

  it("puts the write-ahead file back when the final rename fails", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    await writeFile(`${live(install)}-wal`, "frames");

    await withFakeMv('case "$1" in -f) exit 1;; esac', async () => {
      const error = await failure(install);
      expect(error.remedy).toContain("The rollback did not run");
    });

    await expectUntouched(install, "migrated");
    expect(await readFile(`${live(install)}-wal`, "utf8")).toBe("frames");
  });

  it("puts the write-ahead file back when moving the shared-memory file fails", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    await writeFile(`${live(install)}-wal`, "frames");
    await writeFile(`${live(install)}-shm`, "memory");

    await withFakeMv('case "$1" in *-shm) exit 1;; esac', async () => {
      await failure(install);
    });

    await expectUntouched(install, "migrated");
    expect(await readFile(`${live(install)}-wal`, "utf8")).toBe("frames");
    // SQLite rewrites the shared-memory file when it reads the database; the file must remain.
    const memory = await readFile(`${live(install)}-shm`);
    expect(memory.length).toBeGreaterThan(0);
  });

  it("puts everything back when the script is killed after the write-ahead file moved", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    await writeFile(`${live(install)}-wal`, "frames");

    // The final rename never happens: the script's shell gets a hang-up first.
    await withFakeMv(
      'case "$1" in -f) kill -HUP $PPID; sleep 1; exit 0;; esac',
      async () => {
        await failure(install);
      },
    );

    await expectUntouched(install, "migrated");
    expect(await readFile(`${live(install)}-wal`, "utf8")).toBe("frames");
  });

  it("stops the helper unit after the Node unit, so no helper outlives the restore", async () => {
    const install = await setup();
    await addHelperUnit(install);
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });

    await restore(install);

    expect(valueAt(live(install))).toBe("before");
    expect(await stoppedUnits(install)).toEqual([
      install.service.unitName,
      install.service.helperUnitName,
    ]);
  });

  it("stops only the Node unit for an install from before the helper unit", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });

    await restore(install);

    expect(valueAt(live(install))).toBe("before");
    expect(await stoppedUnits(install)).toEqual([install.service.unitName]);
  });

  it("fails closed, changing nothing, when systemd cannot stop the unit", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });

    const error = await runLocal(
      {
        ...home,
        environment: { ...home.environment, ["MAIA_FAKE_FAIL"]: "stop" },
      },
      restoreBeforeRollback(install, NONCE).pipe(Effect.flip),
    );

    expect(error.message).toContain("could not stop the unit");
    await expectUntouched(install, "migrated");
  });

  it("fails closed, changing nothing, when systemd cannot stop the helper unit", async () => {
    const install = await setup();
    await addHelperUnit(install);
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    const stops = join(install.root, "stops");

    // The stand-in ends itself on the second stop it gets, which is the helper unit's.
    const error = await runLocal(
      {
        ...home,
        environment: {
          ...home.environment,
          ["MAIA_FAKE_ON_STOP"]: `[ ! -e '${stops}' ] || kill -TERM $PPID; : > '${stops}'`,
        },
      },
      restoreBeforeRollback(install, NONCE).pipe(Effect.flip),
    );

    expect(error.message).toContain("could not stop the unit");
    expect(await stoppedUnits(install)).toEqual([
      install.service.unitName,
      install.service.helperUnitName,
    ]);
    await expectUntouched(install, "migrated");
  });

  it("fails closed, changing nothing, when the lock is lost while the unit stops", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    // The stop takes the lock away, as a second install that stole it would.
    const stealing = join(home.home, "stealing");
    await mkdir(stealing);
    await writeFile(
      join(stealing, "systemctl"),
      `#!/bin/sh\ncase "$*" in *" stop "*|*"stop "*) printf stolen > "${join(install.root, ".install-lock", "owner")}";; esac\nexec "${join(home.home, "bin", "systemctl")}" "$@"\n`,
    );
    await chmod(join(stealing, "systemctl"), 0o755);

    const error = await runLocal(
      {
        ...home,
        environment: {
          ...home.environment,
          ["PATH"]: `${stealing}:${home.environment.PATH ?? ""}`,
        },
      },
      restoreBeforeRollback(install, NONCE).pipe(Effect.flip),
    );

    expect(error.message).toContain("no longer holds the install lock");
    await expectUntouched(install, "migrated");
    expect(await stopCalls(install)).toBe(1);
  });

  it("fails closed, changing nothing, when the lock is lost while the helper unit stops", async () => {
    const install = await setup();
    await addHelperUnit(install);
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    // The helper unit's stop takes the lock away, the Node unit's does not.
    const stealing = join(install.root, "stealing");
    await mkdir(stealing);
    await writeFile(
      join(stealing, "systemctl"),
      `#!/bin/sh\ncase "$*" in *"stop ${install.service.helperUnitName}") printf stolen > "${join(install.root, ".install-lock", "owner")}";; esac\nexec "${join(home.home, "bin", "systemctl")}" "$@"\n`,
    );
    await chmod(join(stealing, "systemctl"), 0o755);

    const error = await runLocal(
      {
        ...home,
        environment: {
          ...home.environment,
          ["PATH"]: `${stealing}:${home.environment.PATH ?? ""}`,
        },
      },
      restoreBeforeRollback(install, NONCE).pipe(Effect.flip),
    );

    expect(error.message).toContain("no longer holds the install lock");
    await expectUntouched(install, "migrated");
    expect(await stoppedUnits(install)).toEqual([
      install.service.unitName,
      install.service.helperUnitName,
    ]);
  });
});

describe("the restore point and the restore, when the host fails them", () => {
  it("restores when the Node migrates while the unit stops, instead of skipping on a stale read", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    const migrated = join(home.home, `migrated-${String(counter)}.sqlite`);
    databaseAt(migrated, "migrated", 81);

    // The running Node commits its migration as the stop reaches it.
    const note = await runLocal(
      {
        ...home,
        environment: {
          ...home.environment,
          ["MAIA_FAKE_ON_STOP"]: `cp '${migrated}' '${live(install)}'`,
        },
      },
      restoreBeforeRollback(install, NONCE),
    );

    expect(note).toContain(`restored from ${BACKUP_ONE}`);
    expect(valueAt(live(install))).toBe("before");
    expect(await stopCalls(install)).toBe(1);
  });

  it("fails closed, changing nothing, when the unit still reports active after the stop", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });

    const error = await runLocal(
      {
        ...home,
        environment: {
          ...home.environment,
          ["MAIA_FAKE_ACTIVE_STATE"]: "active",
          ["MAIA_FAKE_STOP_NOOP"]: "1",
        },
      },
      restoreBeforeRollback(install, NONCE).pipe(Effect.flip),
    );

    expect(error.message).toContain("could not stop the unit");
    await expectUntouched(install, "migrated");
  });

  it("keeps the evidence link and reports an incomplete recovery when a write-ahead file cannot move back", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    await writeFile(`${live(install)}-wal`, "committed frames");

    // The final rename fails, and so does every move out of the kept folder.
    await withFakeMv(
      'case "$1" in -f) exit 1;; */rolled-back-*/*) exit 1;; esac',
      async () => {
        const error = await failure(install);
        expect(error.message).toContain("could not be undone completely");
        expect(error.remedy).toContain("was not restored");
        expect(error.remedy).toContain("Do not start the unit");
        expect(error.remedy).toContain(
          `${install.service.workingDirectory}/state/maia/state/<profile>/migration-backups/rolled-back-`,
        );
      },
    );

    const [kept] = await keptFolders(install);
    expect(kept).toBeDefined();
    const folder = join(install.state, "migration-backups", kept ?? "");
    expect(await readFile(join(folder, "maia.sqlite-wal"), "utf8")).toBe(
      "committed frames",
    );
    expect(valueAt(join(folder, "maia.sqlite"))).toBe("migrated");
    expect(await linkCount(live(install))).toBe(2);
    expect(await stopCalls(install)).toBe(1);
    const calls = await readFile(join(home.home, "systemctl.log"), "utf8");
    expect(calls).not.toContain(`restart ${install.service.unitName}`);
  });
});

describe("the report of a rollback that fails after the restore point", () => {
  const releases = { from: "new-release", to: "old-release" };
  const failed = new RemoteInstallError({
    code: "reboot_unsafe",
    message: "The Node would not survive a reboot.",
    remedy: "Enable linger.",
  });

  it("drops the remedy of a rollback failure when nothing was restored", () => {
    const error = afterRestore(undefined, failed, releases);

    expect(error.message).toBe(failed.message);
    expect(error.remedy).toBeUndefined();
  });

  it("guards the manual rollback by the active release after a restore", () => {
    const error = afterRestore("The database was restored.", failed, releases);

    expect(error.message).toContain("The database was restored.");
    expect(error.remedy).toContain("If new-release is active");
    expect(error.remedy).toContain(
      "If old-release is already active, do not run",
    );
  });
});
