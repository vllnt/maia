import { describe, expect, it } from "vitest";

import type { PersistedCommandResult } from "../../storage/journal/index.js";

import { receiptResultFromCommand } from "./codec.js";

const persisted = (eventCursor: string): PersistedCommandResult => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  createdAt: "2026-10-31T10:00:00.000Z",
  duplicate: false,
  eventCursor,
  method: "terminal.create",
  receiptId: "receipt_01",
  resultJson: "{}",
  targetId: "terminal_01",
  targetType: "terminal",
});

const show = (eventCursor: string, oldest: string) =>
  receiptResultFromCommand("command_01", persisted(eventCursor), oldest);

describe("receipt show pruned-event marker", () => {
  it("marks a receipt whose event sits before the oldest retained one", () => {
    expect(show("3", "10")).toMatchObject({ eventsPruned: true });
  });

  it("leaves a receipt at or after the oldest retained event unmarked", () => {
    expect(show("10", "10")).not.toHaveProperty("eventsPruned");
    expect(show("11", "10")).not.toHaveProperty("eventsPruned");
  });

  it("never marks the cursor 0 that live-terminal receipts store", () => {
    expect(show("0", "10")).not.toHaveProperty("eventsPruned");
  });

  it("leaves every receipt unmarked on a journal that was never pruned", () => {
    expect(show("1", "1")).not.toHaveProperty("eventsPruned");
  });
});
