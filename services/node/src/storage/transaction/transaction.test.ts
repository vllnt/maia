import { constants, DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { nodeDatabaseInternals } from "../database/index.js";

import { inImmediateTransaction } from "./transaction.js";

const opened: DatabaseSync[] = [];

const open = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE item (id INTEGER PRIMARY KEY)");
  opened.push(database);
  return database;
};

const count = (database: DatabaseSync): unknown =>
  database.prepare("SELECT COUNT(*) AS total FROM item").get()?.total;

/** The error `run` throws, so a test can check its identity and cause. */
const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

/** SQLite refuses ROLLBACK once `deny()` runs; `BEGIN` and `COMMIT` still work. */
const denyRollback = (database: DatabaseSync): (() => void) => {
  let denied = false;
  database.setAuthorizer((action, argument) =>
    denied && action === constants.SQLITE_TRANSACTION && argument === "ROLLBACK"
      ? constants.SQLITE_DENY
      : constants.SQLITE_OK,
  );
  return () => {
    denied = true;
  };
};

afterEach(() => {
  opened.splice(0).forEach((database) => {
    if (database.isOpen) database.close();
  });
});

describe("inImmediateTransaction", () => {
  it("reads transaction state from the pinned Node", () => {
    const database = open();
    expect(database.isTransaction).toBe(false);
    database.exec("BEGIN IMMEDIATE");
    expect(database.isTransaction).toBe(true);
    database.exec("ROLLBACK");
  });

  it("commits and returns the body's value", () => {
    const database = open();
    const value = inImmediateTransaction(database, () => {
      database.exec("INSERT INTO item (id) VALUES (1)");
      return "done";
    });
    expect(value).toBe("done");
    expect(database.isTransaction).toBe(false);
    expect(count(database)).toBe(1);
  });

  it("rolls back and rethrows the body's error", () => {
    const database = open();
    const failure = new Error("body failed");
    expect(() =>
      inImmediateTransaction(database, () => {
        database.exec("INSERT INTO item (id) VALUES (1)");
        throw failure;
      }),
    ).toThrow(failure);
    expect(database.isTransaction).toBe(false);
    expect(count(database)).toBe(0);
  });

  it("keeps the body's error when the engine already rolled back", () => {
    const database = open();
    database.exec("INSERT INTO item (id) VALUES (1)");
    const failure = thrownBy(() => {
      inImmediateTransaction(database, () => {
        database.exec("INSERT OR ROLLBACK INTO item (id) VALUES (1)");
      });
    });
    expect(failure).toMatchObject({ code: "ERR_SQLITE_ERROR" });
    expect(String(failure)).toMatch(/UNIQUE/u);
    expect(database.isTransaction).toBe(false);
    expect(database.isOpen).toBe(true);
  });

  it("reports a connection retired by a failed ROLLBACK as unavailable", () => {
    const database = open();
    const deny = denyRollback(database);
    const health = () =>
      nodeDatabaseInternals.databaseHealth(database, 1).integrity;
    expect(health()).toBe("ok");
    deny();
    thrownBy(() =>
      inImmediateTransaction(database, () => {
        throw new Error("body failed");
      }),
    );
    expect(health()).toBe("unavailable");
  });

  it("closes the connection when ROLLBACK fails, and keeps the error", () => {
    const database = open();
    const deny = denyRollback(database);
    const failure = new Error("body failed");
    const thrown = thrownBy(() =>
      inImmediateTransaction(database, () => {
        deny();
        throw failure;
      }),
    );
    expect(thrown).toBe(failure);
    expect((thrown as Error).cause).toMatchObject({ message: /authorized/u });
    expect(database.isOpen).toBe(false);
  });

  it("keeps an error cause that is already set", () => {
    const database = open();
    const deny = denyRollback(database);
    const cause = new Error("original cause");
    const failure = new Error("body failed", { cause });
    const thrown = thrownBy(() =>
      inImmediateTransaction(database, () => {
        deny();
        throw failure;
      }),
    );
    expect((thrown as Error).cause).toBe(cause);
  });

  it("fails the next transaction and a savepoint instead of joining", () => {
    const database = open();
    const deny = denyRollback(database);
    expect(() =>
      inImmediateTransaction(database, () => {
        deny();
        throw new Error("body failed");
      }),
    ).toThrow("body failed");
    expect(() => inImmediateTransaction(database, () => 1)).toThrow(
      /not open/u,
    );
    // The journal's follow-up path reads isTransaction, then opens a savepoint.
    expect(() => database.isTransaction).toThrow(/not open/u);
    expect(() => {
      database.exec("SAVEPOINT follow_up_event");
    }).toThrow(/not open/u);
  });

  it("leaves no open transaction after a failed COMMIT", () => {
    const database = open();
    database.exec(
      "CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED); PRAGMA foreign_keys = ON",
    );
    expect(() => {
      inImmediateTransaction(database, () => {
        database.exec("INSERT INTO child (parent_id) VALUES (99)");
        return;
      });
    }).toThrow(/FOREIGN KEY/u);
    expect(database.isTransaction).toBe(false);
  });

  it("fails a nested begin as the hand-written helpers did", () => {
    const database = open();
    expect(() =>
      inImmediateTransaction(database, () =>
        inImmediateTransaction(database, () => 1),
      ),
    ).toThrow(/within a transaction/u);
    expect(database.isTransaction).toBe(false);
  });
});
