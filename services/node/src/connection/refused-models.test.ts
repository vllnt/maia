import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { seedTestConnection } from "../testing/connection-access.js";
import { makeMigratedTestDatabase } from "../testing/database.js";

import { readRefusedModels } from "./refused-models.js";
import { seedEndedTurn } from "./testing/ended-turn.js";

let database: DatabaseSync;
let account = "";

beforeEach(() => {
  database = makeMigratedTestDatabase("1970-01-01T00:00:00.000Z");
  account = seedTestConnection(database, "codex-a");
});

afterEach(() => {
  database.close();
});

describe("readRefusedModels", () => {
  it("names each model whose latest ended turn on the account the provider refused", () => {
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "rate_limited",
      model: "grok-4.5",
    });
    seedEndedTurn(database, { connectionId: account, model: "gpt-6-sol" });
    expect(readRefusedModels(database, account)).toEqual(["gpt-5.5"]);
  });

  it("brings a model back once a later turn on it completes", () => {
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:02:00.000Z",
      model: "gpt-5.5",
    });
    expect(readRefusedModels(database, account)).toEqual([]);
  });

  it("keeps a model hidden when a later turn on it fails for another reason", () => {
    seedEndedTurn(database, {
      connectionId: account,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    ["connection_failed", "authentication_failed", "runtime_failed"].forEach(
      (failureCode) => {
        seedEndedTurn(database, {
          connectionId: account,
          failureCode,
          model: "gpt-5.5",
        });
      },
    );
    expect(readRefusedModels(database, account)).toEqual(["gpt-5.5"]);
  });

  it("decides by when a turn ended, not when it was queued", () => {
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:02:00.000Z",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      model: "gpt-6-sol",
    });
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:02:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-6-sol",
    });
    expect(readRefusedModels(database, account)).toEqual(["gpt-6-sol"]);
  });

  it("keeps a refusal over a turn that completed in the same instant", () => {
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    // A message merged into a running turn completes, with no response, as
    // it merges; the turn it joined can fail in that same millisecond.
    seedEndedTurn(database, {
      connectionId: account,
      endedAt: "1970-01-01T00:01:00.000Z",
      model: "gpt-5.5",
    });
    expect(readRefusedModels(database, account)).toEqual(["gpt-5.5"]);
  });

  it("reads only this account's Sessions", () => {
    const other = seedTestConnection(database, "codex-b");
    seedEndedTurn(database, {
      connectionId: other,
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    expect(readRefusedModels(database, account)).toEqual([]);
    expect(readRefusedModels(database, other)).toEqual(["gpt-5.5"]);
  });
});
