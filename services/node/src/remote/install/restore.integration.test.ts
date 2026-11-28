import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { type HostFacts, planInstall } from "../host/index.js";
import { supportedFacts } from "../testing/facts.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../testing/host.js";
import { holdDatabase } from "../testing/lock-holder.js";

import { hashFile, readAgentPackage } from "./artifacts.js";
import { NodeDrain } from "./drain.js";
import { RemoteInstallError } from "./error.js";
import {
  activateRelease,
  applyWithRollback,
  uploadRelease,
  verifyRelease,
} from "./install.js";
import {
  readCrashes,
  rollbackAfterCrashes,
  rollbackRemoteNode,
} from "./lifecycle.js";
import {
  NodeHealth,
  probeHost,
  type ReadyReport,
  withInstallLock,
} from "./steps.js";

vi.setConfig({ testTimeout: 60_000 });

const BIN = fileURLToPath(new URL("../../../dist/bin/", import.meta.url));
const BUNDLE = join(BIN, "maia-node.mjs");
const CLI = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROFILE = "dev-test";
const ROOT = { kind: "home", segments: [".maia"] } as const;

let home: TestHome;
let helperA: string;
let helperB: string;
let maiaVersion: string;

beforeAll(async () => {
  home = await makeTestHome();
  helperA = join(home.home, "helper-a");
  helperB = join(home.home, "helper-b");
  await writeFile(helperA, "helper release A\n");
  await writeFile(helperB, "helper release B\n");
  const manifest = await readFile(join(BIN, "maia-node.release.json"), "utf8");
  maiaVersion = /"version": "([^"]+)"/u.exec(manifest)?.[1] ?? "";
});

afterAll(async () => {
  await removeTestHome(home);
});

const planFor = (helper: string) =>
  Effect.gen(function* () {
    const artifacts = yield* Effect.all({
      agent: readAgentPackage(BUNDLE),
      bundle: hashFile(BUNDLE),
      cli: hashFile(CLI),
      helper: hashFile(helper),
      main: hashFile(join(BIN, "maia-node-main.mjs")),
      runtime: hashFile(process.execPath),
    });
    const local = yield* probeHost({ profile: PROFILE, root: ROOT });
    const facts: HostFacts = supportedFacts({
      home: local.home,
      root: local.root,
      rootState: local.rootState,
      runtimes: local.runtimes,
      ...(local.current === undefined ? {} : { current: local.current }),
      unit: local.unit,
      versions: local.versions,
      ...(local.manifest === undefined ? {} : { manifest: local.manifest }),
    });
    const outcome = planInstall({
      artifacts: { ...artifacts, maiaVersion },
      facts,
      request: { host: "local", keepReleases: 2, profile: PROFILE },
    });
    return outcome._tag === "Ready"
      ? outcome.plan
      : yield* Effect.die(new Error(JSON.stringify(outcome.blockers)));
  });

/** Sets the schema version of the database when given, and returns it. */
const versionOf = (path: string, version?: number) => {
  const sqlite = new DatabaseSync(path);
  if (version !== undefined) {
    sqlite.exec(`PRAGMA user_version = ${String(version)}`);
  }
  const row = sqlite.prepare("PRAGMA user_version").get();
  sqlite.close();
  return row?.user_version;
};

/** Installs release A on the host, so a later plan for B is an upgrade. */
const installBaseline = async (host: TestHome) => {
  const first = await runLocal(host, planFor(helperA));
  await runLocal(
    host,
    withInstallLock({ ...first.lock, root: first.root }, (nonce) =>
      uploadRelease(first, nonce).pipe(
        Effect.andThen(verifyRelease(first, nonce)),
        Effect.andThen(activateRelease(first, nonce)),
      ),
    ),
  );
};

/** The units the update stopped on the host, in order. */
const stoppedUnits = async (host: TestHome): Promise<string[]> => {
  const log = await readFile(join(host.home, "systemctl.log"), "utf8");
  return log
    .split("\n")
    .filter((call) => call.startsWith("--user stop "))
    .map((call) => call.slice("--user stop ".length));
};

describe("the database restore inside an automatic rollback", () => {
  it("restores the database the new release migrated when the upgrade rolls back", async () => {
    await installBaseline(home);
    const plan = await runLocal(home, planFor(helperB));
    expect(plan.mode).toBe("upgrade");
    const state = join(plan.service.workingDirectory, "state/maia/state/p");
    const database = join(state, "maia.sqlite");
    await mkdir(join(state, "migration-backups"), { recursive: true });
    versionOf(database, 80);
    let migrated = false;
    // The new release migrates the database, with a backup, before it fails its readiness check.
    const awaitReady = () =>
      Effect.gen(function* () {
        const current = yield* Effect.promise(() =>
          readlink(join(home.home, ".maia", "current")),
        );
        if (!current.endsWith(plan.release.id)) return {} as ReadyReport;
        if (!migrated) {
          migrated = true;
          yield* Effect.promise(() =>
            copyFile(
              database,
              join(
                state,
                "migration-backups",
                `migration-v80-${"a".repeat(32)}.sqlite`,
              ),
            ),
          );
          versionOf(database, 81);
        }
        return yield* Effect.fail(
          new RemoteInstallError({
            code: "not_ready",
            message: "The new release is not ready.",
          }),
        );
      });
    try {
      const failure = await runLocal(
        home,
        applyWithRollback(ROOT, plan, join(home.home, "never-paused")).pipe(
          Effect.provideService(NodeHealth, {
            awaitReady,
            awaitSessions: () => Effect.void,
            listSessions: () => Effect.succeed(new Map<string, string>()),
          }),
          Effect.provideService(NodeDrain, () => Effect.void),
          Effect.flip,
        ),
      );

      expect(failure.code).toBe("rolled_back");
      expect(failure.detail).toContain(
        "The database was restored from migration-v80-",
      );
      expect(versionOf(database)).toBe(80);
      expect(await stoppedUnits(home)).toEqual([
        plan.service.unitName,
        plan.service.helperUnitName,
      ]);
    } finally {
      await rm(state, { force: true, recursive: true });
    }
  });

  it("stops the Node unit alone when the upgrade rolls back with nothing to restore, so the helper unit keeps its Sessions", async () => {
    const host = await makeTestHome();
    try {
      await installBaseline(host);
      const good = await activeRelease(host);
      const plan = await runLocal(host, planFor(helperB));
      const state = join(plan.service.workingDirectory, "state/maia/state/p");
      const database = join(state, "maia.sqlite");
      await mkdir(state, { recursive: true });
      versionOf(database, 80);
      // The new release migrates nothing and never gets ready; the previous one is ready again.
      const awaitReady = () =>
        Effect.gen(function* () {
          const current = yield* Effect.promise(() =>
            readlink(join(host.home, ".maia", "current")),
          );
          return current.endsWith(plan.release.id)
            ? yield* Effect.fail(
                new RemoteInstallError({
                  code: "not_ready",
                  message: "The new release is not ready.",
                }),
              )
            : yield* NODE_HEALTH.awaitReady();
        });

      const failure = await runLocal(
        host,
        applyWithRollback(ROOT, plan, join(host.home, "never-paused")).pipe(
          Effect.provideService(NodeHealth, { ...NODE_HEALTH, awaitReady }),
          Effect.provideService(NodeDrain, () => Effect.void),
          Effect.flip,
        ),
      );

      expect(failure.code).toBe("rolled_back");
      expect(await activeRelease(host)).toBe(good);
      expect(versionOf(database)).toBe(80);
      expect(await stoppedUnits(host)).toEqual([plan.service.unitName]);
    } finally {
      await removeTestHome(host);
    }
  });

  it("refuses with busy while the database stays locked, changes nothing, and installs on the retry", async () => {
    const host = await makeTestHome();
    await installBaseline(host);
    const plan = await runLocal(host, planFor(helperB));
    expect(plan.mode).toBe("upgrade");
    const state = join(plan.service.workingDirectory, "state/maia/state/p");
    const database = join(state, "maia.sqlite");
    await mkdir(join(state, "migration-backups"), { recursive: true });
    versionOf(database, 80);
    const current = () => readlink(join(host.home, ".maia", "current"));
    const before = await current();
    const active = async (): Promise<string> =>
      (
        JSON.parse(
          await readFile(join(host.home, ".maia", "install.json"), "utf8"),
        ) as { active: string }
      ).active;
    const activeBefore = await active();
    let drains = 0;
    const apply = (target: typeof plan) =>
      applyWithRollback(ROOT, target, join(host.home, "never-paused")).pipe(
        Effect.provideService(NodeHealth, {
          awaitReady: () => Effect.succeed({} as ReadyReport),
          awaitSessions: () => Effect.void,
          listSessions: () => Effect.succeed(new Map<string, string>()),
        }),
        Effect.provideService(NodeDrain, () =>
          Effect.sync(() => {
            drains += 1;
          }),
        ),
      );
    try {
      const refused = await runLocal(
        host,
        Effect.scoped(
          Effect.gen(function* () {
            const holder = yield* holdDatabase(database);
            const failure = yield* apply(plan).pipe(Effect.flip);
            yield* holder.release;
            return failure;
          }),
        ),
      );

      expect(refused.code).toBe("busy");
      expect(refused.message).toContain("was not activated");
      // Nothing started, drained or switched, and the install lock is free.
      expect(drains).toBe(0);
      expect(await current()).toBe(before);
      expect(await active()).toBe(activeBefore);
      expect(await readdir(join(host.home, ".maia"))).not.toContain(
        ".install-lock",
      );
      expect(versionOf(database)).toBe(80);

      // The refused run staged the release, so the retry plans again, as a new run does.
      const again = await runLocal(host, planFor(helperB));
      await runLocal(host, apply(again));

      expect(drains).toBe(1);
      const after = await current();
      expect(after.endsWith(plan.release.id)).toBe(true);
    } finally {
      await removeTestHome(host);
    }
  });
});

/** Adds one journal event of each type to the database, creating the journal table first when it has none. */
const writeEvents = (path: string, types: readonly string[]) => {
  const sqlite = new DatabaseSync(path);
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS domain_events (global_sequence INTEGER PRIMARY KEY, event_type TEXT NOT NULL)",
  );
  const insert = sqlite.prepare(
    "INSERT INTO domain_events (event_type) VALUES (?)",
  );
  types.forEach((type) => insert.run(type));
  sqlite.close();
};

describe("a crash loop after an update that succeeded", () => {
  it("returns the Node to the last good release, restores its backup and keeps the later writes", async () => {
    const host = await makeTestHome();
    try {
      await installBaseline(host);
      const installRecord = join(host.home, ".maia", "install.json");
      const activeNow = async (): Promise<string> =>
        (
          JSON.parse(await readFile(installRecord, "utf8")) as {
            active: string;
          }
        ).active;
      const good = await activeNow();
      const plan = await runLocal(host, planFor(helperB));
      const state = join(plan.service.workingDirectory, "state/maia/state/p");
      const database = join(state, "maia.sqlite");
      await mkdir(join(state, "migration-backups"), { recursive: true });
      versionOf(database, 80);
      writeEvents(database, ["task.created", "task.created"]);
      let migrated = false;
      // The new release migrates, with a backup, then writes before it crashes in a loop.
      const awaitReady = () =>
        Effect.gen(function* () {
          const current = yield* Effect.promise(() =>
            readlink(join(host.home, ".maia", "current")),
          );
          if (current.endsWith(plan.release.id) && !migrated) {
            migrated = true;
            yield* Effect.promise(() =>
              copyFile(
                database,
                join(
                  state,
                  "migration-backups",
                  `migration-v80-${"a".repeat(32)}.sqlite`,
                ),
              ),
            );
            versionOf(database, 81);
            writeEvents(database, ["run.started", "task.created"]);
          }
          return {} as ReadyReport;
        });
      await runLocal(
        host,
        applyWithRollback(ROOT, plan, join(host.home, "never-paused")).pipe(
          Effect.provideService(NodeHealth, {
            awaitReady,
            awaitSessions: () => Effect.void,
            listSessions: () => Effect.succeed(new Map<string, string>()),
          }),
          Effect.provideService(NodeDrain, () => Effect.void),
        ),
      );
      expect(await activeNow()).toContain(plan.release.id);
      const ledger = join(plan.service.workingDirectory, "crashes");
      await writeFile(ledger, "1000\nnot a time\n1200\n1300\n");

      const request = { profile: PROFILE, root: ROOT };
      expect(await runLocal(host, readCrashes(request))).toEqual([
        1000, 1200, 1300,
      ]);
      const outcome = await runLocal(
        host,
        rollbackAfterCrashes(request).pipe(
          Effect.provideService(NodeHealth, {
            awaitReady: () => Effect.succeed({} as ReadyReport),
            awaitSessions: () => Effect.void,
            listSessions: () => Effect.succeed(new Map<string, string>()),
          }),
        ),
      );

      expect(outcome.from).toBe(plan.release.id);
      expect(outcome.to).toBe(good);
      expect(await activeNow()).toBe(good);
      const link = await readlink(join(host.home, ".maia", "current"));
      expect(link.endsWith(good)).toBe(true);
      expect(versionOf(database)).toBe(80);
      expect(outcome.restore).toContain(
        "2 journal events were written after that backup (run.started:1, task.created:1)",
      );
      const entries = await readdir(join(state, "migration-backups"));
      const folders = entries.filter((name) => name.startsWith("rolled-back-"));
      expect(folders).toHaveLength(1);
      const kept = new DatabaseSync(
        join(state, "migration-backups", folders[0] ?? "", "maia.sqlite"),
        { readOnly: true },
      );
      expect(
        kept.prepare("SELECT count(*) AS n FROM domain_events").get(),
      ).toEqual({ n: 4 });
      kept.close();
      // The ledger belongs to the release that crashed, so the restart drops it.
      expect(await runLocal(host, readCrashes(request))).toEqual([]);
    } finally {
      await removeTestHome(host);
    }
  });

  it("reads the newest 64 whole epoch seconds from the ledger and nothing through a link", async () => {
    const host = await makeTestHome();
    try {
      await installBaseline(host);
      const ledger = join(host.home, ".maia", "profiles", PROFILE, "crashes");
      const request = { profile: PROFILE, root: ROOT };
      expect(await runLocal(host, readCrashes(request))).toEqual([]);
      const lines = Array.from({ length: 70 }, (_, index) => String(index + 1));
      await writeFile(ledger, `${lines.join("\n")}\n`);
      const read = await runLocal(host, readCrashes(request));
      expect(read).toHaveLength(64);
      expect(read.at(-1)).toBe(70);
      await rm(ledger);
      const target = join(host.home, "elsewhere");
      await writeFile(target, "1\n2\n3\n");
      await symlink(target, ledger);
      expect(await runLocal(host, readCrashes(request))).toEqual([]);
    } finally {
      await removeTestHome(host);
    }
  });
});

const NODE_HEALTH = {
  awaitReady: () => Effect.succeed({} as ReadyReport),
  awaitSessions: () => Effect.void,
  listSessions: () => Effect.succeed(new Map<string, string>()),
};

/** The calls the probe makes on every command, which say nothing about a unit. */
const PROBE_CALL = /--version|is-system-running/u;

/** The release the install record names as active. */
const activeRelease = async (host: TestHome): Promise<string> => {
  const record = await readFile(
    join(host.home, ".maia", "install.json"),
    "utf8",
  );
  return /"active":\s*"([^"]+)"/u.exec(record)?.[1] ?? "";
};

/**
 * Installs release A, then upgrades to B. A profile database at schema `from`
 * exists before the upgrade; B's start leaves it there, or, with `to`, moves
 * it to that schema and leaves a backup of the schema before.
 */
const upgradeWith = async (
  host: TestHome,
  database?: { readonly from: number; readonly to?: number },
) => {
  await installBaseline(host);
  const good = await activeRelease(host);
  const plan = await runLocal(host, planFor(helperB));
  const state = join(plan.service.workingDirectory, "state/maia/state/p");
  const path = join(state, "maia.sqlite");
  const backup = `migration-v${String(database?.from ?? 0)}-${"a".repeat(32)}.sqlite`;
  if (database !== undefined) {
    await mkdir(join(state, "migration-backups"), { recursive: true });
    versionOf(path, database.from);
  }
  let started = false;
  const awaitReady = () =>
    Effect.gen(function* () {
      if (!started && database?.to !== undefined) {
        started = true;
        yield* Effect.promise(() =>
          copyFile(path, join(state, "migration-backups", backup)),
        );
        versionOf(path, database.to);
      }
      return {} as ReadyReport;
    });
  await runLocal(
    host,
    applyWithRollback(ROOT, plan, join(host.home, "never-paused")).pipe(
      Effect.provideService(NodeHealth, { ...NODE_HEALTH, awaitReady }),
      Effect.provideService(NodeDrain, () => Effect.void),
    ),
  );
  return { backup, good, path, plan, state };
};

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
