import {
  chmod,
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
import { afterAll, beforeAll, expect } from "vitest";

import {
  inImmediateTransaction,
  type StoreConnection,
} from "../../../../storage/transaction/index.js";
import { scopedConnection } from "../../../../testing/database-files.js";
import { MANAGED_HEADER, serviceDefinition } from "../../../host/index.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../../../testing/host.js";
import { markRestorePoint } from "../point.js";
import { restoreBeforeRollback } from "../restore.js";

export const NONCE = "0123456789abcdef0123456789abcdef";
const HASH = "profilehash";

export let home: TestHome;
export let counter = 0;

/** Makes the test home before the file's tests and removes it after. */
export const useRestoreHome = (): void => {
  beforeAll(async () => {
    home = await makeTestHome();
  });

  afterAll(async () => {
    await removeTestHome(home);
  });
};

/** One install under its own root, with a held lock and a state directory. */
export const setup = async () => {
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

export type Install = Awaited<ReturnType<typeof setup>>;

const seedDatabase = (
  path: string,
  version: number,
  seed: (database: Pick<StoreConnection, "exec" | "prepare">) => void,
) => {
  scopedConnection(path).pipe(
    Effect.map((database) => {
      inImmediateTransaction(database, () => {
        database.exec(`PRAGMA user_version = ${String(version)}`);
        database.exec("CREATE TABLE IF NOT EXISTS notes (value TEXT)");
        seed(database);
      });
    }),
    Effect.scoped,
    Effect.runSync,
  );
};

export const databaseAt = (path: string, value: string, version = 80) => {
  seedDatabase(path, version, (database) => {
    database.exec("DELETE FROM notes");
    database.prepare("INSERT INTO notes VALUES (?)").run(value);
  });
};

export const valueAt = (path: string): string =>
  scopedConnection(path, { readOnly: true }).pipe(
    Effect.map((database) => {
      const row = database.prepare("SELECT value FROM notes").get() as {
        value: string;
      };
      return row.value;
    }),
    Effect.scoped,
    Effect.runSync,
  );

/** The domain journal of a database, holding one event of each type, in order. */
export const journalAt = (
  path: string,
  version: number,
  types: readonly string[],
) => {
  seedDatabase(path, version, (database) => {
    database.exec(
      "CREATE TABLE IF NOT EXISTS domain_events (global_sequence INTEGER PRIMARY KEY, event_type TEXT NOT NULL)",
    );
    const insert = database.prepare(
      "INSERT INTO domain_events (event_type) VALUES (?)",
    );
    types.forEach((type) => insert.run(type));
  });
};

export const eventCount = (path: string): number =>
  scopedConnection(path, { readOnly: true }).pipe(
    Effect.map((database) => {
      const row = database
        .prepare("SELECT count(*) AS n FROM domain_events")
        .get() as { n: number };
      return row.n;
    }),
    Effect.scoped,
    Effect.runSync,
  );

export const BACKUP_ONE = `migration-v80-${"a".repeat(32)}.sqlite`;
export const BACKUP_TWO = `migration-v81-${"b".repeat(32)}.sqlite`;
export const BACKUP_THREE = `migration-v82-${"c".repeat(32)}.sqlite`;
export const BACKUP_FOUR = `migration-v80-${"d".repeat(32)}.sqlite`;

/** A migration backup holding `value`, at schema `version`. */
export const backupWith = (
  install: Install,
  backup: { name: string; value: string; version?: number },
) => {
  const path = join(install.state, "migration-backups", backup.name);
  databaseAt(path, backup.value, backup.version);
  return path;
};

export const takeMarker = (install: Install) =>
  runLocal(home, markRestorePoint(install, NONCE));

export const restore = (install: Install) =>
  runLocal(home, restoreBeforeRollback(install, NONCE));

export const failure = (install: Install) =>
  runLocal(home, restoreBeforeRollback(install, NONCE).pipe(Effect.flip));

/** The units this install's restore stopped, in order. */
export const stoppedUnits = async (install: Install): Promise<string[]> => {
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

export const stopCalls = async (install: Install): Promise<number> => {
  const stopped = await stoppedUnits(install);
  return stopped.filter((unit) => unit === install.service.unitName).length;
};

/** A helper unit file the guards accept, as an install made after the helper unit leaves it. */
export const addHelperUnit = async (install: Install) => {
  await mkdir(dirname(install.service.helperUnitPath), { recursive: true });
  await writeFile(
    install.service.helperUnitPath,
    `${MANAGED_HEADER}\n[Service]\nWorkingDirectory=${install.service.workingDirectory}\n`,
  );
};

/** Whether a copy the restore was preparing is still beside the database. */
export const hasRestoreCopy = async (install: Install): Promise<boolean> => {
  const names = await readdir(install.state);
  return names.some((name) => name.startsWith(".restore-"));
};

export const live = (install: Install) => join(install.state, "maia.sqlite");

export const markerOf = (install: Install) =>
  join(install.service.workingDirectory, `.restore-marker-${NONCE}`);

/** The folders under migration-backups that keep a replaced database. */
export const keptFolders = async (install: Install): Promise<string[]> => {
  const names = await readdir(join(install.state, "migration-backups"));
  return names.filter((name) => name.startsWith("rolled-back-"));
};

/** The number of names the file has. */
export const linkCount = async (path: string): Promise<number> => {
  const info = await lstat(path);
  return info.nlink;
};

/** Runs `body` with a stand-in `mv` first on PATH. */
export const withFakeMv = async (script: string, body: () => Promise<void>) => {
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
export const expectUntouched = async (install: Install, value: string) => {
  expect(valueAt(live(install))).toBe(value);
  expect(await linkCount(live(install))).toBe(1);
  expect(await keptFolders(install)).toEqual([]);
  expect(await hasRestoreCopy(install)).toBe(false);
};
