import {
  copyFile,
  mkdir,
  readFile,
  readlink,
  rm,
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

describe("the database restore inside an automatic rollback", () => {
  it("restores the database the new release migrated when the upgrade rolls back", async () => {
    const first = await runLocal(home, planFor(helperA));
    await runLocal(
      home,
      withInstallLock({ ...first.lock, root: first.root }, (nonce) =>
        uploadRelease(first, nonce).pipe(
          Effect.andThen(verifyRelease(first, nonce)),
          Effect.andThen(activateRelease(first, nonce)),
        ),
      ),
    );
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
    } finally {
      await rm(state, { force: true, recursive: true });
    }
  });
});
