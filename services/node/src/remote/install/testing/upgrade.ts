import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect, Logger } from "effect";
import { expect } from "vitest";

import { inImmediateTransaction } from "../../../storage/transaction/index.js";
import { scopedConnection } from "../../../testing/database-files.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../../testing/host.js";
import { NodeDrain } from "../drain/index.js";
import { NodeHealth, type ReadyReport } from "../health/index.js";
import { RemoteInstallError } from "../step/index.js";
import { applyWithRollback } from "../update.js";

import {
  helperA,
  helperB,
  planFor,
  ROOT,
  stageAndActivate,
} from "./local-install.js";

/** Sets the schema version of the database when given, and returns it. */
export const versionOf = (path: string, version?: number) =>
  scopedConnection(path).pipe(
    Effect.map((database) => {
      if (version !== undefined) {
        inImmediateTransaction(database, () => {
          database.exec(`PRAGMA user_version = ${String(version)}`);
        });
      }
      return database.prepare("PRAGMA user_version").get()?.user_version;
    }),
    Effect.scoped,
    Effect.runSync,
  );

/** Installs release A on the host, so a later plan for B is an upgrade. */
export const installBaseline = async (host: TestHome) => {
  const first = await runLocal(host, planFor(helperA));
  await runLocal(host, stageAndActivate(first));
  return first;
};

// The temporary host runs no service. The readiness port controls when a migration or startup failure occurs.
export const NODE_HEALTH = {
  awaitReady: () => Effect.succeed({} as ReadyReport),
  awaitSessions: () => Effect.void,
  listSessions: () => Effect.succeed(new Map<string, string>()),
};

/** The release the install record names as active. */
export const activeRelease = async (host: TestHome): Promise<string> => {
  const record = await readFile(
    join(host.home, ".maia", "install.json"),
    "utf8",
  );
  return /"active":\s*"([^"]+)"/u.exec(record)?.[1] ?? "";
};

/**
 * A readiness check that, the first time it runs with a `to` schema, copies
 * the database at `path` to `backupPath` and moves it to that schema.
 */
const migratingReady = (path: string, backupPath: string, to?: number) => {
  let started = false;
  return () =>
    Effect.gen(function* () {
      if (!started && to !== undefined) {
        started = true;
        yield* Effect.promise(() => copyFile(path, backupPath));
        versionOf(path, to);
      }
      return {} as ReadyReport;
    });
};

/**
 * Installs release A, then upgrades to B. A profile database at schema `from`
 * exists before the upgrade; B's start leaves it there, or, with `to`, moves
 * it to that schema and leaves a backup of the schema before.
 */
export const upgradeWith = async (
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
  const awaitReady = migratingReady(
    path,
    join(state, "migration-backups", backup),
    database?.to,
  );
  await runLocal(
    host,
    applyWithRollback(ROOT, plan, join(host.home, "never-paused")).pipe(
      Effect.provideService(NodeHealth, { ...NODE_HEALTH, awaitReady }),
      Effect.provideService(NodeDrain, () => Effect.void),
    ),
  );
  return { backup, good, path, plan, state };
};

/** A logger that keeps each step's message without its duration. */
const stepCollector = (steps: string[]) =>
  Logger.make(({ message }) => {
    // The durations vary; the step names and states do not.
    steps.push(
      [message]
        .flat()
        .map(String)
        .join(" ")
        .replace(/ ms=\d+$/u, ""),
    );
  });

/** The host runs no systemd service. Simulate one lost Session at the readiness port. */
const healthLosing = (lost?: string) => {
  let checks = 0;
  return {
    awaitReady: NODE_HEALTH.awaitReady,
    awaitSessions: () =>
      lost !== undefined && (checks += 1) === 1
        ? Effect.fail(
            new RemoteInstallError({
              code: "not_ready",
              message: `${lost} is no longer alive`,
            }),
          )
        : Effect.void,
    listSessions: () =>
      Effect.succeed(
        new Map<string, string>(lost === undefined ? [] : [[lost, "idle"]]),
      ),
  };
};

/** The logged steps of an upgrade on a host of its own; `lost` names a Session that does not come back. */
export const upgradeSteps = async (lost?: string) => {
  const host = await makeTestHome();
  const active = {
    ...host,
    environment: { ...host.environment, ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
  };
  try {
    await installBaseline(active);
    const plan = await runLocal(active, planFor(helperB));
    expect(plan.mode).toBe("upgrade");
    const steps: string[] = [];
    const result = await runLocal(
      active,
      applyWithRollback(ROOT, plan, join(host.home, "never-paused")).pipe(
        Effect.provideService(NodeHealth, healthLosing(lost)),
        Effect.provideService(NodeDrain, () => Effect.void),
        Effect.provide(Logger.layer([stepCollector(steps)])),
        Effect.result,
      ),
    );
    return { result, steps };
  } finally {
    await removeTestHome(host);
  }
};
