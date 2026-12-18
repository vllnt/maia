import { join } from "node:path";

import { Effect } from "effect";

import { nodeDatabaseInternals } from "../../../storage/database/index.js";
import { LATEST_SCHEMA_VERSION } from "../../../storage/schema/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database.js";

export const actorId = "actor_local_user";
export const projectId = "project_01";
export const startedAt = Date.parse("2026-11-19T10:00:00.000Z");

/** Where a switch moves a Session: another account, executor or model. */
export type Target = {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly model?: string;
};

/** The confirmation of a minted switch preview, as a person sends it back. */
export const confirmation = (minted: {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly inputDigest: string;
  readonly proof: string;
  readonly sessionId: string;
  readonly target: Target;
  readonly validUntil: string;
}) => ({
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  sessionId: minted.sessionId,
  target: minted.target,
  validUntil: minted.validUntil,
});

const nodePaths = (root: string) => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix" as const,
});

/** A migrated database with one Workspace and Project whose checkout is `root`. */
const seedDatabase = (root: string, databasePath: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      makeMigratedTestDatabaseFile(databasePath, sessionTestRecordedAt),
    ),
    (seeded) =>
      Effect.sync(() => {
        seedSessionTestWorkspace(seeded, {
          projectId,
          revision: 2n,
          workspaceId: "workspace_01",
        });
        seedSessionTestPrimaryCheckout(seeded, {
          path: root,
          workspaceId: "workspace_01",
        });
      }),
    (seeded) =>
      Effect.sync(() => {
        seeded.close();
      }),
  );

/** The Node database of a switch test under `root`, released with its scope. */
export const openSwitchDatabase = Effect.fn("openSwitchDatabase")(function* (
  root: string,
) {
  const paths = nodePaths(root);
  yield* seedDatabase(root, paths.databasePath);
  return yield* Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
    (database) => database.release.pipe(Effect.orDie),
  );
});
