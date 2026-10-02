import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";

import {
  claimSetupPreview,
  issueSetupPreview,
  recordSetupResult,
} from "./store.js";

const NOW = "2026-10-02T10:00:00.000Z";
const binding = {
  actorId: "actor_local_user",
  commandId: "command_setup",
  inputDigest: `sha256:${"a".repeat(64)}`,
};

const openDatabase = () => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, NOW);
  return database;
};

const at = (seconds: number) =>
  new Date(Date.parse(NOW) + seconds * 1000).toISOString();

describe("setup previews", () => {
  it("stores only a digest of the proof and binds actor, command and digest", () => {
    const database = openDatabase();
    const issued = issueSetupPreview(database, binding, NOW);
    expect(issued).toMatchObject({ expiresAt: at(60), issuedAt: NOW });
    const stored = JSON.stringify(
      database.prepare("SELECT * FROM connection_setup_previews").all(),
    );
    expect(stored).not.toContain(issued.proof);
    const check = { ...binding, proof: issued.proof };
    expect(() => claimSetupPreview(database, check, at(60))).toThrow(
      /current setup preview/u,
    );
    [
      { ...check, actorId: "actor_other" },
      { ...check, commandId: "command_other" },
      { ...check, inputDigest: `sha256:${"b".repeat(64)}` },
      { ...check, proof: "c".repeat(43) },
    ].forEach((mismatch) => {
      expect(() => claimSetupPreview(database, mismatch, at(30))).toThrow(
        /current setup preview/u,
      );
    });
    expect(claimSetupPreview(database, check, at(30))).toEqual({
      state: "claimed",
    });
    expect(() => claimSetupPreview(database, check, at(31))).toThrow(
      /Another confirmation/u,
    );
  });

  it("replays a confirmed result after expiry and records it once", () => {
    const database = openDatabase();
    const issued = issueSetupPreview(database, binding, NOW);
    expect(() => {
      recordSetupResult(database, issued.proof, '{"items":[]}');
    }).toThrow(/current setup preview/u);
    claimSetupPreview(database, { ...binding, proof: issued.proof }, NOW);
    recordSetupResult(database, issued.proof, '{"items":[]}');
    expect(() => {
      recordSetupResult(database, issued.proof, '{"items":[]}');
    }).toThrow(/current setup preview/u);
    expect(
      claimSetupPreview(database, { ...binding, proof: issued.proof }, at(600)),
    ).toEqual({ resultJson: '{"items":[]}', state: "confirmed" });
  });

  it("bounds open previews and prunes expired and day-old ones", () => {
    const database = openDatabase();
    const confirmed = issueSetupPreview(database, binding, NOW);
    claimSetupPreview(database, { ...binding, proof: confirmed.proof }, NOW);
    recordSetupResult(database, confirmed.proof, "{}");
    Array.from({ length: 64 }, (_, index) => index).forEach((index) => {
      issueSetupPreview(
        database,
        { ...binding, commandId: `command_${String(index)}` },
        NOW,
      );
    });
    expect(() => issueSetupPreview(database, binding, NOW)).toThrow(
      /Too many setup previews/u,
    );
    issueSetupPreview(database, binding, at(61));
    const count = () =>
      database
        .prepare("SELECT count(*) AS count FROM connection_setup_previews")
        .get();
    expect(count()).toEqual({ count: 2 });
    issueSetupPreview(database, binding, at(24 * 60 * 60 + 61));
    expect(count()).toEqual({ count: 1 });
  });
});
