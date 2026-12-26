import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { holds, release } from "./fence.js";

const target = { commandId: "cmd_a", sessionId: "s1", stopRevision: "2" };

/** One Session row whose fence the switch `commandId` holds at stop revision 2. */
const fenced = (commandId: string) => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE sessions(session_id TEXT PRIMARY KEY, switch_fence TEXT, stop_revision INTEGER)",
  );
  db.prepare("INSERT INTO sessions VALUES ('s1', ?, 2)").run(commandId);
  return db;
};

describe("an in-place switch's fence row", () => {
  it("holds only for the switch and stop revision that took it", () => {
    const db = fenced("cmd_a");
    expect(holds(db, target)).toBe(true);
    expect(holds(db, { ...target, commandId: "cmd_b" })).toBe(false);
    expect(holds(db, { ...target, stopRevision: "3" })).toBe(false);
  });

  it("stops holding once released", () => {
    const db = fenced("cmd_a");
    release(db, "s1");
    expect(holds(db, target)).toBe(false);
  });
});
