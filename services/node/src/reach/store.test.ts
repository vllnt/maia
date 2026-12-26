import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import type { ReachChange } from "./controller.js";
import {
  confirmReach,
  previewReach,
  type ReachConfirmation,
  readReachSetting,
} from "./store.js";

const PROOF_KEY = new Uint8Array(32).fill(7);
const NOW = "2026-11-03T09:00:00.000Z";
const PAST_EXPIRY = "2026-11-03T09:01:00.000Z";
const FIRST: ReachChange = { bind: { address: "10.0.0.5", port: 47_001 } };
const SECOND: ReachChange = { bind: { address: "10.0.0.6", port: 47_002 } };

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
});

const contextAt = (sampleNow = NOW, actorId = "actor_local_user") => ({
  actorId,
  database,
  proofKey: PROOF_KEY,
  sampleNow: () => sampleNow,
});

const preview = (change: ReachChange, commandId = "command_reach_1") =>
  previewReach(contextAt(), { change, commandId });

const refused = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.code;
    throw error;
  }
  return "";
};

describe("reach store", () => {
  it("is off at revision 0 until a confirmation", () => {
    expect(readReachSetting(database)).toEqual({ revision: "0" });
  });

  it("stores the previewed change with a receipt", () => {
    const shown = preview(FIRST);
    expect(shown).toMatchObject({ change: FIRST, revision: "0" });
    const receipt = confirmReach(contextAt(), shown);
    expect(receipt).toMatchObject({ ...FIRST, replayed: false, revision: "1" });
    expect(receipt.receiptId).not.toBe("");
    expect(readReachSetting(database)).toEqual({ ...FIRST, revision: "1" });
  });

  it("reduces a change to its bind fields and refuses a bind outside the policy", () => {
    const extra = { bind: { ...FIRST.bind, note: "kept out" } } as ReachChange;
    expect(preview(extra).change).toEqual(FIRST);
    [
      { address: "0.0.0.0", port: 47_001 },
      { address: "198.51.100.7", port: 47_001 },
      { address: "10.0.0.5", port: 80 },
    ].forEach((bind) => {
      expect(refused(() => preview({ bind }))).toBe("configuration_invalid");
    });
    expect(readReachSetting(database).revision).toBe("0");
  });

  it("replays an exact retry as the same receipt, even after the preview expired", () => {
    const shown = preview(FIRST);
    const first = confirmReach(contextAt(), shown);
    const again = confirmReach(contextAt(PAST_EXPIRY), shown);
    expect(again).toEqual({ ...first, replayed: true });
    expect(readReachSetting(database).revision).toBe("1");
  });

  it("refuses a confirmation without a preview of this Node, this actor and this change", () => {
    const shown = preview(FIRST);
    const forged: ReachConfirmation = { ...shown, proof: "forged" };
    expect(refused(() => confirmReach(contextAt(), forged))).toBe(
      "storage_conflict",
    );
    const swapped = { ...shown, change: SECOND };
    expect(refused(() => confirmReach(contextAt(), swapped))).toBe(
      "storage_conflict",
    );
    const stranger = contextAt(NOW, "actor_other");
    expect(refused(() => confirmReach(stranger, shown))).toBe(
      "storage_conflict",
    );
    const otherNode = { ...contextAt(), proofKey: new Uint8Array(32).fill(8) };
    expect(refused(() => confirmReach(otherNode, shown))).toBe(
      "storage_conflict",
    );
    expect(readReachSetting(database).revision).toBe("0");
  });

  it("refuses an expired preview", () => {
    const shown = preview(FIRST);
    expect(refused(() => confirmReach(contextAt(PAST_EXPIRY), shown))).toBe(
      "storage_conflict",
    );
    expect(() => confirmReach(contextAt(PAST_EXPIRY), shown)).toThrow(
      "no longer matches its preview or has expired",
    );
    expect(readReachSetting(database).revision).toBe("0");
  });

  it("refuses a stale revision and keeps the stored setting", () => {
    const stale = preview(SECOND, "command_reach_2");
    confirmReach(contextAt(), preview(FIRST));
    expect(refused(() => confirmReach(contextAt(), stale))).toBe(
      "storage_conflict",
    );
    expect(readReachSetting(database)).toEqual({ ...FIRST, revision: "1" });
  });

  it("binds the previewed revision: a stale preview cannot be rewritten to the new revision", () => {
    const stale = preview(SECOND, "command_reach_2");
    confirmReach(contextAt(), preview(FIRST));
    const rewritten = { ...stale, revision: "1" };
    expect(refused(() => confirmReach(contextAt(), rewritten))).toBe(
      "storage_conflict",
    );
    expect(readReachSetting(database)).toEqual({ ...FIRST, revision: "1" });
  });

  it("binds the expiry: an extended validUntil is refused", () => {
    const shown = preview(FIRST);
    const extended = { ...shown, validUntil: "2026-11-03T10:00:00.000Z" };
    expect(refused(() => confirmReach(contextAt(PAST_EXPIRY), extended))).toBe(
      "storage_conflict",
    );
    expect(readReachSetting(database).revision).toBe("0");
  });

  it("binds the command ID: a preview cannot be confirmed as another command", () => {
    const renamed = { ...preview(FIRST), commandId: "command_reach_other" };
    expect(refused(() => confirmReach(contextAt(), renamed))).toBe(
      "storage_conflict",
    );
    expect(readReachSetting(database).revision).toBe("0");
  });

  it("stores only the change in the receipt and the event", () => {
    const padded = {
      ...preview(FIRST),
      note: "kept out",
      transport: "cleartext-http",
    };
    confirmReach(contextAt(), padded);
    const stored = JSON.stringify(FIRST);
    expect(
      database
        .prepare(
          "SELECT result_json AS resultJson FROM command_receipts WHERE method = 'node.reach.confirm'",
        )
        .all(),
    ).toEqual([{ resultJson: stored }]);
    expect(
      database
        .prepare(
          "SELECT event_type AS eventType, payload_json AS payloadJson FROM domain_events WHERE aggregate_type = 'node' AND aggregate_id = 'reach'",
        )
        .all(),
    ).toEqual([{ eventType: "node.reach.changed", payloadJson: stored }]);
  });

  it("refuses a reused command ID with a different change", () => {
    confirmReach(contextAt(), preview(FIRST));
    const reused = preview(SECOND);
    expect(refused(() => confirmReach(contextAt(), reused))).toBe(
      "storage_conflict",
    );
    expect(readReachSetting(database)).toEqual({ ...FIRST, revision: "1" });
  });

  it("disables reach through the same preview and confirmation", () => {
    confirmReach(contextAt(), preview(FIRST));
    const off = previewReach(contextAt(), {
      change: {},
      commandId: "command_reach_off",
    });
    expect(off).toMatchObject({ change: {}, revision: "1" });
    expect(confirmReach(contextAt(), off)).toMatchObject({
      replayed: false,
      revision: "2",
    });
    expect(readReachSetting(database)).toEqual({ revision: "2" });
  });
});
