import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";

import * as relayStorage from "./index.js";
import { readVoicePiRelay, reconcileInFlightVoicePiRelays } from "./index.js";

const recordedAt = "2026-09-01T12:00:00.000Z";

describe("voice Pi relay storage scope", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(":memory:");
    applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
  });

  afterEach(() => {
    database.close();
  });

  it("exposes exactly the relay operations the voice index re-exports", () => {
    expect(Object.keys(relayStorage).sort()).toEqual([
      "acknowledgeVoicePiRelay",
      "claimPreparedVoicePiRelay",
      "dispatchManagedVoiceTurn",
      "fenceVoicePiRelayOutcomeUnknown",
      "prepareVoicePiRelay",
      "previewManagedVoiceTurn",
      "previewVoicePiRelay",
      "readVoicePiRelay",
      "reconcileInFlightVoicePiRelays",
      "reconcileVoicePiRelay",
    ]);
  });

  it("reports an unknown relay command as not found", () => {
    expect(() => readVoicePiRelay(database, "command_unknown")).toThrow(
      "The voice Pi relay was not found.",
    );
  });

  it("reconciles nothing while no relay is in flight", () => {
    expect(reconcileInFlightVoicePiRelays(database, recordedAt)).toBe(0);
  });
});
