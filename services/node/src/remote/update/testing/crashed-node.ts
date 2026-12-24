import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";

import { builtNodeReader } from "../../../testing/built-node-environment.js";
import { RemoteCommand } from "../../command/index.js";
import {
  type HostFacts,
  planInstall,
  type ReleaseArtifacts,
  renderLockScript,
  renderMarkRestorePointScript,
  renderUnlockScript,
  RUNTIME_FILE,
} from "../../host/index.js";
import {
  activateRelease,
  hashFile,
  probeHost,
  readReleaseArtifacts,
  uploadRelease,
  verifyRelease,
} from "../../install/index.js";
import { supportedFacts } from "../../testing/facts.js";
import { runLocal, type TestHome } from "../../testing/host.js";

export const CRASHED_PROFILE = "dev-test";

const ROOT = { kind: "home", segments: [".maia"] } as const;
const NONCE = "0123456789abcdef0123456789abcdef";
const BIN = fileURLToPath(new URL("../../../../dist/bin/", import.meta.url));
const CLI = fileURLToPath(
  new URL("../../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const AGENT = fileURLToPath(
  new URL("../../../../../../packages/agent/", import.meta.url),
);

/**
 * The Node's build staged as an update stages a release: launcher, bundle,
 * helper, CLI, worker package and a manifest that lists no panel.
 */
const stageBuild = async (directory: string): Promise<string> => {
  await Promise.all(
    ["maia-node.mjs", "maia-node-main.mjs", "maia-process-host-linux-x64"].map(
      (name) => copyFile(join(BIN, name), join(directory, name)),
    ),
  );
  await copyFile(CLI, join(directory, "maia.mjs"));
  const agent = join(directory, "node_modules/@maiaos/agent");
  await mkdir(agent, { recursive: true });
  await Promise.all(
    ["package.json", "README.md", "dist"].map((entry) =>
      cp(join(AGENT, entry), join(agent, entry), { recursive: true }),
    ),
  );
  const manifest = JSON.parse(
    await readFile(join(BIN, "maia-node.release.json"), "utf8"),
  ) as { artifacts: { role: string }[] };
  manifest.artifacts = manifest.artifacts.filter(
    ({ role }) => role !== "panel",
  );
  const path = join(directory, "maia-node.release.json");
  await writeFile(path, JSON.stringify(manifest));
  return path;
};

/** A script of the install path, run on the test host as a step of it; a failed one stops the fixture. */
const step = (script: string) =>
  Effect.gen(function* () {
    const result = yield* (yield* RemoteCommand).run(script);
    if (result.exitCode !== 0) {
      return yield* Effect.die(
        new Error(`${script.slice(0, 80)}: ${result.stderr}`),
      );
    }
  }).pipe(Effect.orDie);

/** The plan for installing `artifacts` on the host the test home stands for, as the recorded VPS facts see it. */
const planFor = (artifacts: ReleaseArtifacts) =>
  Effect.gen(function* () {
    const local = yield* probeHost({ profile: CRASHED_PROFILE, root: ROOT });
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
      artifacts,
      facts,
      request: { host: "local", keepReleases: 2, profile: CRASHED_PROFILE },
    });
    return outcome._tag === "Ready"
      ? outcome.plan
      : yield* Effect.die(new Error(JSON.stringify(outcome.blockers)));
  });

/** The install an update runs, under the install lock and without the Node: upload, verify, restore point (an upgrade), activate. */
const installRelease = (artifacts: ReleaseArtifacts) =>
  Effect.gen(function* () {
    const plan = yield* planFor(artifacts);
    yield* step(
      renderLockScript({ ...plan.lock, nonce: NONCE, root: plan.root }),
    );
    yield* uploadRelease(plan, NONCE).pipe(
      Effect.andThen(verifyRelease(plan, NONCE)),
      Effect.andThen(
        // A first install has no database to mark.
        plan.mode === "upgrade"
          ? step(
              renderMarkRestorePointScript({
                nonce: NONCE,
                root: plan.root,
                runtime: `${plan.runtime.directory}/bin/${RUNTIME_FILE}`,
                workingDirectory: plan.service.workingDirectory,
              }),
            )
          : Effect.void,
      ),
      Effect.andThen(activateRelease(plan, NONCE)),
      Effect.ensuring(
        step(renderUnlockScript({ nonce: NONCE, root: plan.root })),
      ),
    );
    return plan;
  });

const sqlite = (path: string, statements: string) => {
  const database = new DatabaseSync(path);
  database.exec(statements);
  database.close();
};

export type CrashedNode = {
  /** The release the Node is on right now, as the install record names it. */
  readonly activeRelease: () => Promise<string>;
  /** The Node's database, at the schema version the update migrated it to. */
  readonly database: string;
  /** The crash ledger the unit's supervisor appends to. */
  readonly ledger: string;
  /** The release the Node ran before the update. */
  readonly previous: string;
};

/** Two releases of the staged build; the second differs in its helper, so the host sees an upgrade. */
const releasesOf = async (host: TestHome, stage: string) => {
  const helper = join(host.home, "helper-b");
  await writeFile(helper, "helper release B\n");
  return runLocal(
    host,
    Effect.gen(function* () {
      const built = yield* readReleaseArtifacts({
        releaseManifest: yield* Effect.promise(() => stageBuild(stage)),
        runtime: process.execPath,
      });
      return [built, { ...built, helper: yield* hashFile(helper) }] as const;
    }),
  );
};

/** The database at schema version 80, with two journal events, before the update. */
const seedDatabase = async (state: string): Promise<string> => {
  const database = join(state, "maia.sqlite");
  await mkdir(join(state, "migration-backups"), { recursive: true });
  sqlite(
    database,
    "PRAGMA user_version = 80; CREATE TABLE domain_events (global_sequence INTEGER PRIMARY KEY, event_type TEXT NOT NULL); INSERT INTO domain_events (event_type) VALUES ('task.created'), ('task.created')",
  );
  return database;
};

/** What the updated release does to the database: backs it up, migrates it to 81 and writes two events. */
const migrate = async (state: string, database: string): Promise<void> => {
  await copyFile(
    database,
    join(state, "migration-backups", `migration-v80-${"a".repeat(32)}.sqlite`),
  );
  sqlite(
    database,
    "PRAGMA user_version = 81; INSERT INTO domain_events (event_type) VALUES ('run.started'), ('task.created')",
  );
};

/**
 * Puts a Node on `host` through an update that migrated its database from
 * schema version 80 to 81 (with a backup) and wrote journal events before it
 * started to crash. `stage` is an empty directory for the staged build.
 */
export const updateIntoCrashLoop = async (
  host: TestHome,
  stage: string,
): Promise<CrashedNode> => {
  const [first, second] = await releasesOf(host, stage);
  const activeRelease = async (): Promise<string> =>
    (
      JSON.parse(
        await readFile(join(host.home, ".maia", "install.json"), "utf8"),
      ) as { active: string }
    ).active;
  const { service } = await runLocal(host, installRelease(first));
  const previous = await activeRelease();
  const state = join(service.workingDirectory, "state/maia/state/p");
  const database = await seedDatabase(state);
  await runLocal(host, installRelease(second));
  await migrate(state, database);
  return {
    activeRelease,
    database,
    ledger: join(service.workingDirectory, "crashes"),
    previous,
  };
};

/** The schema version of a database. */
export const schemaVersionOf = (path: string): unknown => {
  const database = new DatabaseSync(path, builtNodeReader);
  const row = database.prepare("PRAGMA user_version").get();
  database.close();
  return row?.user_version;
};
