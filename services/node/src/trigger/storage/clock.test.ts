import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { TriggerCreateParameters } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createSession,
  sessionCreateRequestDigest,
} from "../../session/storage/index.js";
import { configureDatabase } from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";

import {
  expireTriggers,
  fireDueTimeTriggers,
  pruneEndedTriggers,
} from "./clock.js";
import { createTrigger } from "./commands.js";
import { listTriggerFires, requireTrigger } from "./records.js";

const MINUTE = 60_000;
const START = Date.parse(sessionTestRecordedAt);
const at = (offset: number) => new Date(START + offset).toISOString();

const openStore = (path: string) => {
  const database = makeMigratedTestDatabaseFile(path, sessionTestRecordedAt);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  const parameters = {
    commandId: "command_clock_session",
    expectedRevision: "0" as const,
    workspaceId: "workspace_01",
  };
  const sessionId = createSession(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session.id;
  return { database, sessionId };
};

const arm = (
  database: DatabaseSync,
  parameters: TriggerCreateParameters,
  now = sessionTestRecordedAt,
) =>
  createTrigger(
    { actorId: "actor_local_user", database, now, origin: "person" },
    parameters,
  ).trigger.triggerId;

/** One clock pass at `now`, as the Node's loop runs it. */
const pass = (database: DatabaseSync, now: string) =>
  inImmediateTransaction(database, () => ({
    expired: expireTriggers(database, now),
    fired: fireDueTimeTriggers(database, now),
  }));

describe("trigger clock", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "maia-trigger-clock-"));
  });
  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it("fires one missed slot of each trigger after a restart, then nothing twice", () => {
    const path = join(root, "state.sqlite");
    const first = openStore(path);
    const repeating = arm(first.database, {
      commandId: "command_create_01",
      everyMinutes: 10,
      expiresInMinutes: 120,
      maxFires: 5,
      sessionId: first.sessionId,
      source: "time",
    });
    const oneShot = arm(first.database, {
      at: at(15 * MINUTE),
      commandId: "command_create_02",
      sessionId: first.sessionId,
      source: "time",
    });
    first.database.close();

    const reopened = new DatabaseSync(path);
    configureDatabase(reopened);
    expect(pass(reopened, at(35 * MINUTE))).toEqual({ expired: 0, fired: 2 });
    expect(pass(reopened, at(35 * MINUTE))).toEqual({ expired: 0, fired: 0 });

    expect(requireTrigger(reopened, repeating)).toMatchObject({
      firesUsed: 1,
      nextDueAt: at(40 * MINUTE),
      state: "armed",
    });
    expect(
      listTriggerFires(reopened, repeating).map(({ eventKey }) => eventKey),
    ).toEqual([`due:${at(30 * MINUTE)}`]);
    expect(requireTrigger(reopened, oneShot).state).toBe("fired");

    expect(pass(reopened, at(40 * MINUTE))).toEqual({ expired: 0, fired: 1 });
    expect(
      reopened.prepare("SELECT COUNT(*) AS n FROM trigger_fires").get(),
    ).toEqual({ n: 3 });
    reopened.close();
  });

  it("fires no slot at or past the expiry, and expires the trigger instead", () => {
    const { database, sessionId } = openStore(join(root, "state.sqlite"));
    const repeating = arm(database, {
      commandId: "command_create_01",
      everyMinutes: 10,
      expiresInMinutes: 25,
      sessionId,
      source: "time",
    });

    expect(pass(database, at(60 * MINUTE))).toEqual({ expired: 1, fired: 0 });
    expect(requireTrigger(database, repeating).state).toBe("expired");
    expect(listTriggerFires(database, repeating)).toEqual([]);
    database.close();
  });

  it("prunes a trigger a week after it ended, with its fires, once none waits, and keeps an armed one", () => {
    const { database, sessionId } = openStore(join(root, "state.sqlite"));
    const ended = arm(database, {
      at: at(5 * MINUTE),
      commandId: "command_create_01",
      sessionId,
      source: "time",
    });
    const armed = arm(database, {
      commandId: "command_create_02",
      everyMinutes: 60,
      expiresInMinutes: 7 * 24 * 60,
      sessionId,
      source: "time",
    });
    pass(database, at(5 * MINUTE));

    const week = 7 * 24 * 60 * MINUTE;
    expect(pruneEndedTriggers(database, at(5 * MINUTE + week - 1))).toBe(0);
    expect(pruneEndedTriggers(database, at(5 * MINUTE + week + 1))).toBe(0);
    database
      .prepare(
        "UPDATE trigger_fires SET outcome = 'refused', refusal_code = 'session_archived' WHERE trigger_id = ?",
      )
      .run(ended);
    expect(pruneEndedTriggers(database, at(5 * MINUTE + week + 1))).toBe(1);
    expect(
      database
        .prepare(
          "SELECT trigger_id AS id FROM triggers WHERE origin <> 'default'",
        )
        .all(),
    ).toEqual([{ id: armed }]);
    expect(
      database
        .prepare("SELECT COUNT(*) AS n FROM trigger_fires WHERE trigger_id = ?")
        .get(ended),
    ).toEqual({ n: 0 });
    database.close();
  });
});
