import {
  mkdir,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  addHelperUnit,
  BACKUP_FOUR,
  BACKUP_ONE,
  BACKUP_THREE,
  BACKUP_TWO,
  backupWith,
  databaseAt,
  eventCount,
  expectUntouched,
  failure,
  hasRestoreCopy,
  journalAt,
  keptFolders,
  linkCount,
  live,
  restore,
  setup,
  stopCalls,
  stoppedUnits,
  takeMarker,
  useRestoreHome,
  valueAt,
} from "./testing/install-root.js";

useRestoreHome();

describe("restoring the database on an automatic rollback", () => {
  it("restores the oldest backup the update made and keeps the migrated database", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    backupWith(install, { name: BACKUP_TWO, value: "middle" });
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    databaseAt(live(install), "migrated", 82);
    await writeFile(`${live(install)}-wal`, "stale write-ahead frames");

    const note = await restore(install);

    expect(valueAt(live(install))).toBe("before");
    expect(note).toContain(`restored from ${BACKUP_ONE}`);
    expect(note).toContain(`Newer backups left in place: ${BACKUP_TWO}`);
    const folders = await keptFolders(install);
    const kept = folders[0];
    expect(kept).toBeDefined();
    expect(note).toContain(kept ?? "");
    const evidence = join(install.state, "migration-backups", kept ?? "");
    expect(valueAt(join(evidence, "maia.sqlite"))).toBe("migrated");
    expect(await readFile(join(evidence, "maia.sqlite-wal"), "utf8")).toBe(
      "stale write-ahead frames",
    );
    await expect(readFile(`${live(install)}-wal`)).rejects.toThrow();
    const entries = await readdir(join(install.state, "migration-backups"));
    expect(entries).toContain(BACKUP_ONE);
    expect(entries).toContain(BACKUP_TWO);
    expect(await linkCount(live(install))).toBe(1);
    expect(await hasRestoreCopy(install)).toBe(false);
    expect(await stopCalls(install)).toBe(1);
  });

  it("reports what the new release wrote after the backup and keeps it in the kept database", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    journalAt(join(install.state, "migration-backups", BACKUP_ONE), 80, [
      "task.created",
      "task.created",
    ]);
    journalAt(live(install), 81, [
      "task.created",
      "task.created",
      "run.started",
      "task.created",
      "run.started",
    ]);

    const note = await restore(install);

    expect(note).toContain(
      " 3 journal events were written after that backup (run.started:2, task.created:1); they stay in the kept database.",
    );
    const [kept] = await keptFolders(install);
    const evidence = join(
      install.state,
      "migration-backups",
      kept ?? "",
      "maia.sqlite",
    );
    expect(eventCount(evidence)).toBe(5);
    expect(eventCount(live(install))).toBe(2);
  });

  it("says nothing was written when the new release wrote no event after the backup", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    journalAt(join(install.state, "migration-backups", BACKUP_ONE), 80, [
      "task.created",
    ]);
    journalAt(live(install), 81, ["task.created"]);

    expect(await restore(install)).toContain(
      " Nothing was written after that backup.",
    );
  });

  it("says it could not count, and where the writes are, when the journal cannot be read", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    databaseAt(live(install), "migrated", 81);

    const note = await restore(install);

    expect(note).toContain(
      " Maia could not count what was written after that backup; the kept database holds it.",
    );
    expect(note).not.toContain("Nothing was written");
  });

  it("leaves a database alone that the update did not migrate", async () => {
    const install = await setup();
    databaseAt(live(install), "current");
    backupWith(install, { name: BACKUP_ONE, value: "from an earlier update" });
    await takeMarker(install);

    expect(await restore(install)).toBeUndefined();

    await expectUntouched(install, "current");
    expect(await stopCalls(install)).toBe(1);
  });

  it("leaves a database alone at the restore point's version, whatever backups appeared", async () => {
    const install = await setup();
    databaseAt(live(install), "current");
    await takeMarker(install);
    // A Node that crashes on every start writes a backup each time and migrates nothing.
    backupWith(install, { name: BACKUP_ONE, value: "crash loop" });

    expect(await restore(install)).toBeUndefined();

    await expectUntouched(install, "current");
  });

  it("restores the backup at the restore point's version, whatever the file times say", async () => {
    const install = await setup();
    databaseAt(live(install), "migrated");
    const earlier = backupWith(install, {
      name: BACKUP_ONE,
      value: "from a month ago",
    });
    await takeMarker(install);
    const first = backupWith(install, {
      name: BACKUP_FOUR,
      value: "before",
    });
    const second = backupWith(install, { name: BACKUP_TWO, value: "after" });
    const third = backupWith(install, { name: BACKUP_THREE, value: "later" });
    databaseAt(live(install), "migrated", 83);
    // A scrub rewrote the old backup and every time is now the same second.
    const now = new Date();
    await Promise.all(
      [earlier, first, second, third].map((path) => utimes(path, now, now)),
    );

    const note = await restore(install);

    expect(note).toContain(`restored from ${BACKUP_FOUR}`);
    expect(note).toContain(
      `Newer backups left in place: ${BACKUP_TWO}, ${BACKUP_THREE}`,
    );
    expect(valueAt(live(install))).toBe("before");
  });

  it("takes the oldest of several backups at that version", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    const newer = backupWith(install, { name: BACKUP_ONE, value: "newer" });
    const older = backupWith(install, { name: BACKUP_FOUR, value: "older" });
    await utimes(
      newer,
      new Date(2_000_000_000_000),
      new Date(2_000_000_000_000),
    );
    await utimes(
      older,
      new Date(1_000_000_000_000),
      new Date(1_000_000_000_000),
    );
    databaseAt(live(install), "migrated", 81);

    const note = await restore(install);

    expect(note).toContain(`restored from ${BACKUP_FOUR}`);
    expect(valueAt(live(install))).toBe("older");
  });

  it("compares versions as numbers, so version 9 comes before version 10", async () => {
    const install = await setup();
    databaseAt(live(install), "before", 9);
    await takeMarker(install);
    backupWith(install, {
      name: `migration-v10-${"b".repeat(32)}.sqlite`,
      value: "after",
      version: 10,
    });
    backupWith(install, {
      name: `migration-v9-${"a".repeat(32)}.sqlite`,
      value: "before",
      version: 9,
    });
    databaseAt(live(install), "migrated", 11);

    const note = await restore(install);

    expect(note).toContain("restored from migration-v9-");
    expect(valueAt(live(install))).toBe("before");
  });

  it("leaves the helper unit running when the update migrated nothing, so its Sessions live through the rollback", async () => {
    const install = await setup();
    await addHelperUnit(install);
    databaseAt(live(install), "before");
    await takeMarker(install);

    expect(await restore(install)).toBeUndefined();

    expect(valueAt(live(install))).toBe("before");
    expect(await stoppedUnits(install)).toEqual([install.service.unitName]);
  });

  it("leaves the helper unit running when the restore refuses, because the database stays", async () => {
    const install = await setup();
    await addHelperUnit(install);
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);

    const error = await failure(install);

    expect(error.message).toContain("left no backup of the old one");
    expect(await stoppedUnits(install)).toEqual([install.service.unitName]);
    await expectUntouched(install, "migrated");
  });

  it("keeps the newest three rolled-back folders", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    const oldFolders = [1, 2, 3, 4].map(
      (day) => `rolled-back-2020010${String(day)}T000000Z`,
    );
    await Promise.all(
      oldFolders.map(async (name) => {
        const folder = join(install.state, "migration-backups", name);
        await mkdir(folder);
        await writeFile(join(folder, "maia.sqlite"), name);
      }),
    );

    await restore(install);

    const kept = await keptFolders(install);
    expect(kept).toHaveLength(3);
    expect(kept).toContain(oldFolders[3]);
    expect(kept).toContain(oldFolders[2]);
    expect(kept).not.toContain(oldFolders[0]);
  });

  it("keeps this run's folder when older folders sort after it, as a skewed clock makes them", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    const skewed = [1, 2, 3].map(
      (day) => `rolled-back-209901${String(day).padStart(2, "0")}T000000Z`,
    );
    await Promise.all(
      skewed.map(async (name) => {
        const folder = join(install.state, "migration-backups", name);
        await mkdir(folder);
        await writeFile(join(folder, "maia.sqlite"), name);
      }),
    );

    await restore(install);

    const folders = await keptFolders(install);
    const mine = folders.filter((name) => !skewed.includes(name));
    expect(mine).toHaveLength(1);
    const evidence = join(
      install.state,
      "migration-backups",
      mine[0] ?? "",
      "maia.sqlite",
    );
    expect(valueAt(evidence)).toBe("migrated");
    expect(valueAt(live(install))).toBe("before");
  });

  it("fails closed when the update migrated the database but left no backup", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    databaseAt(live(install), "migrated", 81);

    const error = await failure(install);

    expect(error.message).toContain("schema version from 80 to 81");
    expect(error.message).toContain("left no backup of the old one");
    expect(error.remedy).toContain("Do not run");
    await expectUntouched(install, "migrated");
    expect(await stopCalls(install)).toBe(1);
  });

  it("fails closed when the schema version of the database is unknown", async () => {
    const install = await setup();
    await writeFile(live(install), "not a database");
    await takeMarker(install);

    const error = await failure(install);

    expect(error.message).toContain("schema version of the database");
    expect(error.message).toContain("unknown");
    expect(error.remedy).toContain("Do not run");
    expect(await stopCalls(install)).toBe(1);
  });

  it("fails closed when two profile databases exist", async () => {
    const install = await setup();
    databaseAt(live(install), "one");
    const other = join(
      install.service.workingDirectory,
      "state",
      "maia",
      "state",
      "otherhash",
    );
    await mkdir(other, { recursive: true });
    databaseAt(join(other, "maia.sqlite"), "two");
    await takeMarker(install);

    const error = await failure(install);

    expect(error.message).toContain("More than one profile database");
    expect(await stopCalls(install)).toBe(1);
  });

  it("fails closed when the database existed at the restore point and is gone", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    await rm(live(install));

    const error = await failure(install);

    expect(error.message).toContain("is gone now");
    expect(error.remedy).toContain("the unit is stopped");
    expect(error.remedy).toContain("Do not run");
    expect(await stopCalls(install)).toBe(1);
  });
});
