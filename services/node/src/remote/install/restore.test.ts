import { execFile } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { Effect, Fiber, Logger } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  MANAGED_HEADER,
  renderCheckDatabaseScript,
  renderMarkRestorePointScript,
  RUNTIME_FILE,
  serviceDefinition,
} from "../host/index.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../testing/host.js";
import { holdDatabase } from "../testing/lock-holder.js";

import { RemoteInstallError } from "./error.js";
import {
  afterRestore,
  databaseRefusal,
  markRestorePoint,
  restoreBeforeRollback,
} from "./restore.js";
import { runStep } from "./steps.js";

const NONCE = "0123456789abcdef0123456789abcdef";
const HASH = "profilehash";

let home: TestHome;
let counter = 0;

beforeAll(async () => {
  home = await makeTestHome();
});

afterAll(async () => {
  await removeTestHome(home);
});

/** One install under its own root, with a held lock and a state directory. */
const setup = async () => {
  counter += 1;
  const root = join(home.home, `root-${String(counter)}`);
  const service = serviceDefinition({
    home: home.home,
    profile: `p${String(counter)}`,
    releaseId: "0.0.0-0123456789ab",
    root,
    runtimeId: "node-0123456789ab",
  });
  const runtimeDirectory = join(root, "runtime", "node-0123456789ab");
  await mkdir(join(runtimeDirectory, "bin"), { recursive: true });
  await symlink(process.execPath, join(runtimeDirectory, "bin", "node"));
  await mkdir(join(root, ".install-lock"), { recursive: true });
  await writeFile(join(root, ".install-lock", "owner"), NONCE);
  const state = join(service.workingDirectory, "state", "maia", "state", HASH);
  await mkdir(join(state, "migration-backups"), { recursive: true });
  return { root, runtimeDirectory, service, state };
};

type Install = Awaited<ReturnType<typeof setup>>;

const databaseAt = (path: string, value: string, version = 80) => {
  const database = new DatabaseSync(path);
  database.exec(`PRAGMA user_version = ${String(version)}`);
  database.exec(`CREATE TABLE IF NOT EXISTS notes (value TEXT)`);
  database.exec("DELETE FROM notes");
  database.prepare("INSERT INTO notes VALUES (?)").run(value);
  database.close();
};

const valueAt = (path: string): string => {
  const database = new DatabaseSync(path, { readOnly: true });
  const row = database.prepare("SELECT value FROM notes").get() as {
    value: string;
  };
  database.close();
  return row.value;
};

/** The domain journal of a database, holding one event of each type, in order. */
const journalAt = (path: string, version: number, types: readonly string[]) => {
  const database = new DatabaseSync(path);
  database.exec(`PRAGMA user_version = ${String(version)}`);
  database.exec("CREATE TABLE IF NOT EXISTS notes (value TEXT)");
  database.exec(
    "CREATE TABLE IF NOT EXISTS domain_events (global_sequence INTEGER PRIMARY KEY, event_type TEXT NOT NULL)",
  );
  const insert = database.prepare(
    "INSERT INTO domain_events (event_type) VALUES (?)",
  );
  types.forEach((type) => insert.run(type));
  database.close();
};

const eventCount = (path: string): number => {
  const database = new DatabaseSync(path, { readOnly: true });
  const row = database
    .prepare("SELECT count(*) AS n FROM domain_events")
    .get() as { n: number };
  database.close();
  return row.n;
};

const BACKUP_ONE = `migration-v80-${"a".repeat(32)}.sqlite`;
const BACKUP_TWO = `migration-v81-${"b".repeat(32)}.sqlite`;
const BACKUP_THREE = `migration-v82-${"c".repeat(32)}.sqlite`;
const BACKUP_FOUR = `migration-v80-${"d".repeat(32)}.sqlite`;

/** A migration backup holding `value`, at schema `version`. */
const backupWith = (
  install: Install,
  backup: { name: string; value: string; version?: number },
) => {
  const path = join(install.state, "migration-backups", backup.name);
  databaseAt(path, backup.value, backup.version);
  return path;
};

const takeMarker = (install: Install) =>
  runLocal(home, markRestorePoint(install, NONCE));

const restore = (install: Install) =>
  runLocal(home, restoreBeforeRollback(install, NONCE));

const failure = (install: Install) =>
  runLocal(home, restoreBeforeRollback(install, NONCE).pipe(Effect.flip));

/** The units this install's restore stopped, in order. */
const stoppedUnits = async (install: Install): Promise<string[]> => {
  const log = await readFile(join(home.home, "systemctl.log"), "utf8").catch(
    () => "",
  );
  const own = new Set([
    install.service.unitName,
    install.service.helperUnitName,
  ]);
  return log
    .split("\n")
    .filter((line) => line.startsWith("--user stop "))
    .map((line) => line.slice("--user stop ".length))
    .filter((unit) => own.has(unit));
};

const stopCalls = async (install: Install): Promise<number> => {
  const stopped = await stoppedUnits(install);
  return stopped.filter((unit) => unit === install.service.unitName).length;
};

/** A helper unit file the guards accept, as an install made after the helper unit leaves it. */
const addHelperUnit = async (install: Install) => {
  await mkdir(dirname(install.service.helperUnitPath), { recursive: true });
  await writeFile(
    install.service.helperUnitPath,
    `${MANAGED_HEADER}\n[Service]\nWorkingDirectory=${install.service.workingDirectory}\n`,
  );
};

/** Whether a copy the restore was preparing is still beside the database. */
const hasRestoreCopy = async (install: Install): Promise<boolean> => {
  const names = await readdir(install.state);
  return names.some((name) => name.startsWith(".restore-"));
};

const live = (install: Install) => join(install.state, "maia.sqlite");

const markerOf = (install: Install) =>
  join(install.service.workingDirectory, `.restore-marker-${NONCE}`);

/** The folders under migration-backups that keep a replaced database. */
const keptFolders = async (install: Install): Promise<string[]> => {
  const names = await readdir(join(install.state, "migration-backups"));
  return names.filter((name) => name.startsWith("rolled-back-"));
};

/** The number of names the file has. */
const linkCount = async (path: string): Promise<number> => {
  const info = await lstat(path);
  return info.nlink;
};

/** Runs `body` with a stand-in `mv` first on PATH. */
const withFakeMv = async (script: string, body: () => Promise<void>) => {
  const fake = join(home.home, "bin", "mv");
  await writeFile(fake, `#!/bin/sh\n${script}\nexec /bin/mv "$@"\n`);
  await chmod(fake, 0o755);
  try {
    await body();
  } finally {
    await rm(fake);
  }
};

/** The database stands as before: one name, no copy beside it, nothing kept. */
const expectUntouched = async (install: Install, value: string) => {
  expect(valueAt(live(install))).toBe(value);
  expect(await linkCount(live(install))).toBe(1);
  expect(await keptFolders(install)).toEqual([]);
  expect(await hasRestoreCopy(install)).toBe(false);
};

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

  it("takes the newest restore point under a later lock when told to, and refuses it otherwise", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    databaseAt(live(install), "migrated", 81);
    const later = "fedcba9876543210fedcba9876543210";
    await writeFile(join(install.root, ".install-lock", "owner"), later);

    const refused = await runLocal(
      home,
      restoreBeforeRollback(install, later).pipe(Effect.flip),
    );
    expect(refused.message).toContain("restore point is missing");
    expect(valueAt(live(install))).toBe("migrated");

    const note = await runLocal(
      home,
      restoreBeforeRollback(install, later, true),
    );
    expect(note).toContain(`restored from ${BACKUP_ONE}`);
    expect(valueAt(live(install))).toBe("before");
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

  it("fails closed, changing nothing, when the restore point is missing", async () => {
    const install = await setup();
    databaseAt(live(install), "migrated");
    backupWith(install, { name: BACKUP_ONE, value: "before" });

    const error = await failure(install);

    expect(error.message).toContain("restore point is missing");
    expect(error.remedy).toContain("Do not run");
    expect(error.remedy).not.toContain("unit is stopped");
    expect(error.remedy).toContain("may still be running");
    expect(valueAt(live(install))).toBe("migrated");
    expect(await stopCalls(install)).toBe(0);
  });

  it("fails closed when the restore point stops before its end line", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    // A marker cut short lists no backups, so every old one would look new.
    const text = await readFile(markerOf(install), "utf8");
    const lines = text.split("\n");
    await writeFile(
      markerOf(install),
      lines.filter((line) => line !== "end").join("\n"),
    );
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "an old backup" });

    const error = await failure(install);

    expect(error.message).toContain("missing or incomplete");
    expect(error.remedy).toContain("Do not run");
    expect(error.remedy).not.toContain("unit is stopped");
    await expectUntouched(install, "migrated");
    expect(await stopCalls(install)).toBe(0);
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

  it("leaves the rollback to run when the restore point saw no database either", async () => {
    const install = await setup();
    await rm(install.state, { force: true, recursive: true });
    await takeMarker(install);

    expect(await restore(install)).toBeUndefined();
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

describe("the restore point and the restore, when the host fails them", () => {
  const unreadable = [
    ["the profile's state directory", (install: Install) => install.state],
    [
      "the backup directory",
      (install: Install) => join(install.state, "migration-backups"),
    ],
  ] as const;

  it.skipIf(process.getuid?.() === 0).each(unreadable)(
    "takes no restore point when %s cannot be read, and names why",
    async (_name, locate) => {
      const install = await setup();
      databaseAt(live(install), "before");
      backupWith(install, { name: BACKUP_ONE, value: "ancient" });
      const hidden = locate(install);
      await chmod(hidden, 0o000);
      try {
        const error = await runLocal(
          home,
          runStep(
            "Mark restore point",
            renderMarkRestorePointScript({
              nonce: NONCE,
              root: install.root,
              runtime: `${install.runtimeDirectory}/bin/${RUNTIME_FILE}`,
              workingDirectory: install.service.workingDirectory,
            }),
          ).pipe(Effect.flip),
        );
        expect(error.detail ?? error.message).toContain(
          "migration backups could not be listed",
        );
      } finally {
        await chmod(hidden, 0o755);
      }

      const names = await readdir(install.service.workingDirectory);
      expect(
        names.filter((name) => name.startsWith(".restore-marker-")),
      ).toEqual([]);
      // Once the directory reads again, the ancient backup must not pass as this update's.
      databaseAt(live(install), "migrated", 81);
      const refused = await failure(install);
      expect(refused.message).toContain("restore point is missing");
      await expectUntouched(install, "migrated");
    },
  );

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

/** Puts a runtime in the install that runs the real one and logs each attempt: its exit status and how long it ran. */
const timedRuntime = async (
  install: Install,
  options: { readonly before?: string; readonly fifo?: string } = {},
) => {
  const log = join(install.root, "runtime.log");
  const timing = join(install.root, "timing.cjs");
  await writeFile(
    timing,
    `const started = Date.now(); process.on("exit", (code) => require("node:fs").appendFileSync(${JSON.stringify(log)}, "exit " + String(code) + " " + String(Date.now() - started) + "\\n"));`,
  );
  const runtime = join(install.runtimeDirectory, "bin", "node");
  await rm(runtime);
  const fifo = options.fifo ?? "";
  await writeFile(
    runtime,
    `#!/bin/sh\n'${process.execPath}' -r '${timing}' ${options.before ?? ""} "$@"\nstatus=$?\n[ "$status" != 3 ] || [ ! -p '${fifo}' ] || echo busy > '${fifo}'\nexit $status\n`,
  );
  await chmod(runtime, 0o755);
  return async () => {
    const text = await readFile(log, "utf8").catch(() => "");
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [, status = "", ms = ""] = line.split(" ");
        return { ms: Number(ms), status: Number(status) };
      });
  };
};

/** A FIFO the runtime writes to when an attempt exits busy; the scope unblocks a pending read and closes it. */
const busySignal = (install: Install) =>
  Effect.gen(function* () {
    const fifo = join(install.root, "busy.fifo");
    yield* Effect.promise(async () => promisify(execFile)("mkfifo", [fifo]));
    // Opened for reading and writing, so neither end waits for the other.
    const handle = yield* Effect.acquireRelease(
      Effect.promise(async () => open(fifo, "r+")),
      (opened) =>
        Effect.promise(async () => {
          await opened.write("x").catch(() => 0);
          await opened.close();
        }),
    );
    return {
      fifo,
      next: Effect.promise(async () => handle.read(Buffer.alloc(16))).pipe(
        Effect.timeout("15 seconds"),
      ),
    };
  });

const WAIT = 300;
const WAITED = 250;

describe("the restore point, when the live database is locked", () => {
  it(
    "reads again after an attempt waited and failed busy, so a lock that clears does not cost the restore point",
    () =>
      runLocal(
        home,
        Effect.scoped(
          Effect.gen(function* () {
            const install = yield* Effect.promise(setup);
            databaseAt(live(install), "before", 83);
            const holder = yield* holdDatabase(live(install));
            const signal = yield* busySignal(install);
            const attempts = yield* Effect.promise(async () =>
              timedRuntime(install, { fifo: signal.fifo }),
            );
            const taken = yield* markRestorePoint(install, NONCE, {
              attempts: 20,
              pauseSeconds: 1,
              timeoutMs: WAIT,
            }).pipe(Effect.forkScoped);
            // An attempt has waited and failed busy before the lock goes.
            yield* signal.next;
            yield* holder.release;
            yield* Fiber.join(taken);

            const marker = yield* Effect.promise(async () =>
              readFile(markerOf(install), "utf8"),
            );
            expect(marker).toContain("version=83");
            const lines = yield* Effect.promise(attempts);
            expect(lines.at(-1)?.status).toBe(0);
            const failed = lines.filter((line) => line.status === 3);
            expect(failed.length).toBeGreaterThan(0);
            expect(failed.map((line) => line.ms >= WAITED)).not.toContain(
              false,
            );
          }),
        ),
      ),
    40_000,
  );

  it(
    "refuses with busy when SQLite's own timeout runs out, after waiting the bound on each attempt",
    () =>
      runLocal(
        home,
        Effect.scoped(
          Effect.gen(function* () {
            const install = yield* Effect.promise(setup);
            databaseAt(live(install), "before", 83);
            yield* holdDatabase(live(install));
            const attempts = yield* Effect.promise(async () =>
              timedRuntime(install),
            );

            const error = yield* markRestorePoint(install, NONCE, {
              attempts: 2,
              pauseSeconds: 0,
              timeoutMs: WAIT,
            }).pipe(Effect.flip);

            expect(error.code).toBe("busy");
            expect(error.remedy).toBeDefined();
            const lines = yield* Effect.promise(attempts);
            // Each attempt ran for the SQLite timeout, so it waited and did not fail at once.
            expect(lines.map((line) => line.status)).toEqual([3, 3]);
            expect(lines.map((line) => line.ms >= WAITED)).not.toContain(false);
            const names = yield* Effect.promise(async () =>
              readdir(install.service.workingDirectory),
            );
            expect(
              names.filter((name) => name.startsWith(".restore-marker-")),
            ).toEqual([]);
          }),
        ),
      ),
    40_000,
  );

  it.each([5, 261])(
    "treats result code %i of the BUSY family as busy",
    async (errcode) => {
      const install = await setup();
      databaseAt(live(install), "before", 83);
      const stub = join(install.root, "stub.cjs");
      await writeFile(
        stub,
        `const Module = require("node:module"); const load = Module._load; Module._load = function (request, ...rest) { if (request === "node:sqlite") { return { DatabaseSync: class { constructor() { throw Object.assign(new Error("stub"), { errcode: ${String(errcode)} }); } } }; } return load.call(this, request, ...rest); };`,
      );
      await timedRuntime(install, { before: `-r '${stub}'` });

      const error = await runLocal(
        home,
        markRestorePoint(install, NONCE, {
          attempts: 1,
          pauseSeconds: 0,
          timeoutMs: 50,
        }).pipe(Effect.flip),
      );

      expect(error.code).toBe("busy");
    },
  );

  it("keeps a marker without a version for a database that fails for another reason", async () => {
    const install = await setup();
    await writeFile(live(install), "this is not a database");

    await takeMarker(install);

    const marker = await readFile(markerOf(install), "utf8");
    expect(marker).toContain("databases=1");
    expect(marker).not.toContain("version=");
  });

  it.skipIf(process.getuid?.() === 0)(
    "logs the restore point as failed when the host could not take it, though the update goes on",
    async () => {
      const install = await setup();
      databaseAt(live(install), "before");
      const hidden = join(install.state, "migration-backups");
      await chmod(hidden, 0o000);
      const steps: string[] = [];
      const collect = Logger.make(({ message }) => {
        steps.push([message].flat().map(String).join(" "));
      });
      try {
        await runLocal(
          home,
          markRestorePoint(install, NONCE).pipe(
            Effect.provide(Logger.layer([collect])),
          ),
        );
      } finally {
        await chmod(hidden, 0o755);
      }
      expect(steps.map((step) => step.replace(/ ms=\d+$/u, ""))).toEqual([
        "step=restore-point state=start",
        "step=restore-point state=failed",
      ]);
    },
  );
});

const migrated = (lines = "state=p\n"): string =>
  `${lines}restore=unsafe\nreason=migrated\nmarked=80\nlive=81\n`;

describe("the check before a manual rollback", () => {
  const WORKING = "/home/u/.maia/profiles/dev";
  const FOLDER = `${WORKING}/state/maia/state/p/migration-backups/`;

  it("renders a script that only reads: it stops, writes, moves and removes nothing", () => {
    const script = renderCheckDatabaseScript({
      nonce: NONCE,
      root: "/home/u/.maia",
      runtime: "/home/u/.maia/runtime/node-0123456789ab/bin/node",
      service: serviceDefinition({
        home: "/home/u",
        profile: "dev",
        releaseId: "0.0.0-0123456789ab",
        root: "/home/u/.maia",
        runtimeId: "node-0123456789ab",
      }),
    });

    expect(script).not.toMatch(
      /systemctl|\b(?:rm|mv|cp|ln|mkdir|chmod|touch|sync)\b|>>|cat >/u,
    );
    expect(script).toContain("s/^version=//p");
    expect(script).toContain('"$live" -le "$marked"');
    expect(script).not.toContain('"$live" -eq');
  });

  it("allows a rollback the host found nothing in the way of", () => {
    expect(
      databaseRefusal("state=p\nrestore=none\n", "0.0.0-old", WORKING),
    ).toBeUndefined();
  });

  it("names both schemas, the previous release, the folder and the backup the host named", () => {
    const refusal = databaseRefusal(
      migrated(`state=p\nbackup=${BACKUP_ONE}\n`),
      "0.0.0-old",
      WORKING,
    );

    expect(refusal?.code).toBe("step_failed");
    expect(refusal?.message).toBe(
      "The database is at schema 81, and the previous release 0.0.0-old last ran it at schema 80, so it would not start. The rollback did not run and nothing was changed.",
    );
    expect(refusal?.remedy).toContain("never restores the database");
    expect(refusal?.remedy).toContain(
      `The backup of this update is ${FOLDER}${BACKUP_ONE}.`,
    );
    expect(refusal?.remedy).toContain("'maia node update rollback <node>'");
  });

  it("names the folder alone when the host named no backup", () => {
    const refusal = databaseRefusal(migrated(), "0.0.0-old", WORKING);

    expect(refusal?.remedy).toContain(
      `The migration backups are in ${FOLDER}.`,
    );
    expect(refusal?.remedy).not.toContain("The backup of this update");
  });

  it.each([
    [
      "a state name that is a path",
      migrated(`state=../../etc\nbackup=${BACKUP_ONE}\n`),
      "../",
    ],
    [
      "a backup name outside the pattern",
      migrated("state=p\nbackup=$(rm -rf ~).sqlite\n"),
      "rm -rf",
    ],
    [
      "a backup of another shape",
      migrated(`state=p\nbackup=${BACKUP_ONE}.evil\n`),
      ".evil",
    ],
  ])("never prints %s", (_label, stdout, hostile) => {
    const refusal = databaseRefusal(stdout, "0.0.0-old", WORKING);
    const text = `${refusal?.message ?? ""} ${refusal?.remedy ?? ""}`;

    expect(text).not.toContain(hostile);
    expect(text).not.toContain("The backup of this update");
    expect(text).toContain("never restores the database");
  });

  it("gives the generic sentence for a version outside the pattern or a reason Maia does not know", () => {
    const generic =
      "Maia cannot show that the previous release 0.0.0-old opens this database: the host's answer was not one Maia knows. The rollback did not run and nothing was changed.";

    expect(
      databaseRefusal(
        "restore=unsafe\nreason=migrated\nmarked=8; id\nlive=81\n",
        "0.0.0-old",
        WORKING,
      )?.message,
    ).toBe(generic);
    expect(
      databaseRefusal(
        "restore=unsafe\nreason=$(whoami)\n",
        "0.0.0-old",
        WORKING,
      )?.message,
    ).toBe(generic);
    expect(databaseRefusal("", "0.0.0-old", WORKING)?.message).toBe(generic);
  });

  it.each([
    ["many_databases", "more than one profile database exists"],
    [
      "no_marker",
      "the restore point the last install left is missing or incomplete",
    ],
    [
      "no_version",
      "the schema version of the database, now or at the restore point, did not answer",
    ],
  ])("says why for %s", (reason, sentence) => {
    const refusal = databaseRefusal(
      `restore=unsafe\nreason=${reason}\n`,
      "0.0.0-old",
      WORKING,
    );

    expect(refusal?.message).toBe(
      `Maia cannot show that the previous release 0.0.0-old opens this database: ${sentence}. The rollback did not run and nothing was changed.`,
    );
  });
});
