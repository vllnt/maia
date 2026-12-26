import {
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Semaphore } from "effect";

import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import { makeGithubDatabaseOperations } from "../database-operations.js";

import { APP_ID, INSTALLATION_ID } from "./api-fixtures.js";

export const OPERATOR = "actor_local_user";

const pair = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

/** A throwaway 2048-bit App key generated for this run; nothing here is a real credential. */
export const TEST_APP_KEY_PEM = pair.privateKey;
export const TEST_APP_PUBLIC_KEY: KeyObject = createPublicKey(pair.publicKey);

/** A Session row in a state, the way a launch leaves it. */
export const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  state: "running" | "stopped" = "running",
): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', ?, 1, ?, ?)`,
    )
    .run(sessionId, state, sessionTestRecordedAt, sessionTestRecordedAt);
  database.exec("PRAGMA foreign_keys = ON");
};

/** A queued turn row under `commandId`, the way a wake's send leaves it; returns its ID. */
export const insertQueuedTurn = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly sessionId: string;
    readonly text: string;
  },
): string => {
  const turnId = `turn_${input.commandId}`;
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state,
         input_text, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', ?, 1, 1, ?, ?)`,
    )
    .run(
      turnId,
      input.sessionId,
      input.commandId,
      input.text,
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
  database.exec("PRAGMA foreign_keys = ON");
  return turnId;
};

/** The events of the link's batch in flight: the ones the wake the watcher sends now carries. */
export const batchKeysOf = (
  database: DatabaseSync,
  linkId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT event_key AS key FROM trigger_fires
      WHERE trigger_id = ? AND outcome = 'pending' AND batch_key IS NOT NULL
      ORDER BY rowid`,
    )
    .all(`trg_pr_${linkId}`)
    .map((row) => String(row.key));

/**
 * The Node's database with its GitHub operations. Record ids count up from
 * `0001` with each request, so a test reads them from results.
 */
export const makeGithubTestStore = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  insertSession(database, "session_01");
  let counter = 0;
  const operations = makeGithubDatabaseOperations({
    database,
    makeId: Effect.sync(() => String(++counter).padStart(4, "0")),
    semaphore: yield* Semaphore.make(1),
  });
  return { database, operations };
});

export const createConnectionRequest = (
  overrides: { readonly commandId?: string; readonly name?: string } = {},
) =>
  ({
    method: "connection.github.create",
    parameters: {
      appId: APP_ID,
      commandId: overrides.commandId ?? "command_create",
      installationId: INSTALLATION_ID,
      name: overrides.name ?? "example-org",
      privateKey: TEST_APP_KEY_PEM,
    },
  }) as const;
