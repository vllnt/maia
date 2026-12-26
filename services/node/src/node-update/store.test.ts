import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  type ApplyConfirmation,
  applyReceipt,
  commitPause,
  commitPolicy,
  findPauseReceipt,
  findPolicyReceipt,
  type NodeUpdateStoreContext,
  type PolicyCommand,
  previewApply,
  previewRollback,
  readPolicyRevision,
  readUpdateRevision,
  type RollbackConfirmation,
  rollbackReceipt,
} from "./store.js";

const PROOF_KEY = new Uint8Array(32).fill(7);
const NOW = "2026-11-21T09:00:00.000Z";
const PAST_EXPIRY = "2026-11-21T09:01:00.000Z";
const ACTOR = "actor_local_user";

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
});

const contextAt = (
  sampleNow = NOW,
  actorId = ACTOR,
): NodeUpdateStoreContext => ({
  actorId,
  database,
  proofKey: PROOF_KEY,
  sampleNow: () => sampleNow,
});

const preview = (node = "node-a", commandId = "command_update_1") =>
  previewRollback(contextAt(), { commandId, from: "1.0.0-canary.9", node });

/** What the Node's writer does for a confirmation: match it, then commit. */
const confirm = (
  context: NodeUpdateStoreContext,
  request: RollbackConfirmation,
) => {
  const receipt = rollbackReceipt(request);
  return receipt.find(context) ?? receipt.commit(context);
};

const previewUpdate = (node = "node-a", commandId = "command_apply_1") =>
  previewApply(contextAt(), {
    commandId,
    from: "1.0.0-canary.9",
    node,
    to: "1.0.0-canary.10",
  });

/** The same lookup-then-commit for an update confirmation. */
const confirmUpdate = (
  context: NodeUpdateStoreContext,
  request: ApplyConfirmation,
) => {
  const receipt = applyReceipt(request);
  return receipt.find(context) ?? receipt.commit(context);
};

const refused = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.code;
    throw error;
  }
  return "";
};

const receipts = (method: string) =>
  database
    .prepare(
      "SELECT result_json AS resultJson FROM command_receipts WHERE method = ?",
    )
    .all(method);

describe("rollback preview", () => {
  it("binds the Node, the version, the revision and a short expiry, and writes nothing", () => {
    const shown = preview();
    expect(shown).toMatchObject({
      commandId: "command_update_1",
      from: "1.0.0-canary.9",
      node: "node-a",
      revision: "0",
      validUntil: "2026-11-21T09:00:30.000Z",
    });
    expect(shown.inputDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(shown.proof).toHaveLength(43);
    expect(receipts("node.update.rollback.confirm")).toEqual([]);
    expect(
      database.prepare("SELECT count(*) AS count FROM domain_events").get(),
    ).toEqual({ count: 0 });
  });

  it("gives the same proof for the same input and another for any change", () => {
    const first = preview();
    expect(preview()).toEqual(first);
    expect(preview("node-b").proof).not.toBe(first.proof);
    expect(preview("node-a", "command_update_2").proof).not.toBe(first.proof);
    expect(
      previewRollback(contextAt(NOW, "actor_other"), {
        commandId: "command_update_1",
        from: "1.0.0-canary.9",
        node: "node-a",
      }).proof,
    ).not.toBe(first.proof);
  });
});

describe("rollback confirmation", () => {
  it("writes one receipt and one event for the previewed Node", () => {
    const shown = preview();
    const receipt = confirm(contextAt(), shown);
    expect(receipt.duplicate).toBe(false);
    expect(receipt.receiptId).not.toBe("");
    expect(receipts("node.update.rollback.confirm")).toEqual([
      {
        resultJson: JSON.stringify({
          from: "1.0.0-canary.9",
          node: "node-a",
        }),
      },
    ]);
    expect(
      database
        .prepare(
          "SELECT event_type AS eventType, aggregate_id AS aggregateId FROM domain_events",
        )
        .all(),
    ).toEqual([
      {
        aggregateId: "update-rollback-node-a",
        eventType: "node.update.rollback-requested",
      },
    ]);
  });

  it("replays an exact retry as the same receipt, even after the preview expired", () => {
    const shown = preview();
    const first = confirm(contextAt(), shown);
    const again = confirm(contextAt(PAST_EXPIRY), shown);
    expect(again.receiptId).toBe(first.receiptId);
    expect(again.duplicate).toBe(true);
    expect(receipts("node.update.rollback.confirm")).toHaveLength(1);
  });

  it("refuses a confirmation without a preview of this Node, this actor and this input", () => {
    const shown = preview();
    const refusals = [
      { ...shown, proof: "forged".padEnd(43, "x") },
      { ...shown, from: "1.0.0-canary.10" },
      { ...shown, node: "node-b" },
      { ...shown, inputDigest: "0".repeat(64) },
      { ...shown, commandId: "command_update_other" },
    ].map((request) => refused(() => confirm(contextAt(), request)));
    expect(refusals).toEqual(
      Array.from({ length: 5 }).fill("storage_conflict"),
    );
    expect(refused(() => confirm(contextAt(NOW, "actor_other"), shown))).toBe(
      "storage_conflict",
    );
    expect(
      refused(() =>
        confirm(
          { ...contextAt(), proofKey: new Uint8Array(32).fill(8) },
          shown,
        ),
      ),
    ).toBe("storage_conflict");
    expect(receipts("node.update.rollback.confirm")).toEqual([]);
  });

  it("refuses an expired preview and an extended expiry", () => {
    const shown = preview();
    expect(refused(() => confirm(contextAt(PAST_EXPIRY), shown))).toBe(
      "storage_conflict",
    );
    expect(() => confirm(contextAt(PAST_EXPIRY), shown)).toThrow(
      "no longer matches its preview, has expired or follows a newer rollback",
    );
    const extended = { ...shown, validUntil: "2026-11-21T10:00:00.000Z" };
    expect(refused(() => confirm(contextAt(PAST_EXPIRY), extended))).toBe(
      "storage_conflict",
    );
    expect(receipts("node.update.rollback.confirm")).toEqual([]);
  });

  it("refuses a stale revision: a confirmed rollback stales the previews before it", () => {
    const stale = preview("node-a", "command_update_2");
    confirm(contextAt(), preview());
    expect(refused(() => confirm(contextAt(), stale))).toBe("storage_conflict");
    // The Node applies the request between the lookup and the commit, so the lookup alone must refuse.
    expect(refused(() => rollbackReceipt(stale).find(contextAt()))).toBe(
      "storage_conflict",
    );
    const rewritten = { ...stale, revision: "1" };
    expect(refused(() => confirm(contextAt(), rewritten))).toBe(
      "storage_conflict",
    );
    expect(receipts("node.update.rollback.confirm")).toHaveLength(1);
  });

  it("keeps each Node's rollbacks apart: another Node's confirmation never stales it", () => {
    const other = preview("node-b", "command_update_3");
    confirm(contextAt(), preview());
    expect(confirm(contextAt(), other).duplicate).toBe(false);
    expect(receipts("node.update.rollback.confirm")).toHaveLength(2);
  });

  it("refuses a reused command ID with different input", () => {
    confirm(contextAt(), preview());
    const reused = preview("node-b");
    expect(refused(() => confirm(contextAt(), reused))).toBe(
      "storage_conflict",
    );
  });
});

describe("update preview and confirmation", () => {
  it("binds the Node, both versions, the revision and a short expiry, and writes nothing", () => {
    const shown = previewUpdate();
    expect(shown).toMatchObject({
      commandId: "command_apply_1",
      from: "1.0.0-canary.9",
      node: "node-a",
      revision: "0",
      to: "1.0.0-canary.10",
      validUntil: "2026-11-21T09:00:30.000Z",
    });
    expect(shown.proof).toHaveLength(43);
    expect(receipts("node.update.apply.confirm")).toEqual([]);
    expect(
      database.prepare("SELECT count(*) AS count FROM domain_events").get(),
    ).toEqual({ count: 0 });
  });

  it("writes one receipt and one event on the Node's update stream", () => {
    const receipt = confirmUpdate(contextAt(), previewUpdate());
    expect(receipt.duplicate).toBe(false);
    expect(receipts("node.update.apply.confirm")).toEqual([
      {
        resultJson: JSON.stringify({
          from: "1.0.0-canary.9",
          node: "node-a",
          to: "1.0.0-canary.10",
        }),
      },
    ]);
    expect(
      database
        .prepare(
          "SELECT event_type AS eventType, aggregate_id AS aggregateId FROM domain_events",
        )
        .all(),
    ).toEqual([
      {
        aggregateId: "update-apply-node-a",
        eventType: "node.update.apply-requested",
      },
    ]);
  });

  it("replays an exact retry as the same receipt, even after the preview expired", () => {
    const shown = previewUpdate();
    const first = confirmUpdate(contextAt(), shown);
    const again = confirmUpdate(contextAt(PAST_EXPIRY), shown);
    expect(again).toMatchObject({
      duplicate: true,
      receiptId: first.receiptId,
    });
    expect(receipts("node.update.apply.confirm")).toHaveLength(1);
  });

  it("binds the version to install: another version, a forged proof and a rollback's proof are refused", () => {
    const shown = previewUpdate();
    const rolledBack = previewRollback(contextAt(), {
      commandId: "command_apply_1",
      from: "1.0.0-canary.9",
      node: "node-a",
    });
    const refusals = [
      { ...shown, to: "1.0.0-canary.11" },
      { ...shown, proof: "forged".padEnd(43, "x") },
      { ...shown, ...rolledBack, to: shown.to },
    ].map((request) => refused(() => confirmUpdate(contextAt(), request)));
    expect(refusals).toEqual(
      Array.from({ length: 3 }).fill("storage_conflict"),
    );
    expect(receipts("node.update.apply.confirm")).toEqual([]);
  });

  it("refuses an expired preview with a message that names the update", () => {
    expect(() =>
      confirmUpdate(contextAt(PAST_EXPIRY), previewUpdate()),
    ).toThrow(
      "The update confirmation no longer matches its preview, has expired or follows a newer update",
    );
  });

  it("refuses a stale revision, before and at the commit", () => {
    const stale = previewUpdate("node-a", "command_apply_2");
    confirmUpdate(contextAt(), previewUpdate());
    expect(refused(() => applyReceipt(stale).find(contextAt()))).toBe(
      "storage_conflict",
    );
    expect(refused(() => applyReceipt(stale).commit(contextAt()))).toBe(
      "storage_conflict",
    );
    expect(receipts("node.update.apply.confirm")).toHaveLength(1);
  });

  it("keeps each Node's updates, and rollbacks, on streams of their own", () => {
    const sameNode = previewUpdate("node-a", "command_apply_2");
    const otherNode = previewUpdate("node-b", "command_apply_3");
    confirmUpdate(contextAt(), previewUpdate());
    confirm(contextAt(), preview("node-a", "command_update_1"));
    expect(confirmUpdate(contextAt(), otherNode).duplicate).toBe(false);
    expect(refused(() => confirmUpdate(contextAt(), sameNode))).toBe(
      "storage_conflict",
    );
    expect(
      confirm(contextAt(), preview("node-a", "command_update_2")).duplicate,
    ).toBe(false);
  });

  it("does not stale an update preview with a pause", () => {
    const shown = previewUpdate();
    commitPause(contextAt(), {
      commandId: "command_pause_1",
      method: "node.update.pause",
    });
    expect(confirmUpdate(contextAt(), shown).duplicate).toBe(false);
  });
});

describe("pause and resume receipts", () => {
  const pause = {
    commandId: "command_pause_1",
    method: "node.update.pause",
  } as const;

  it("starts at revision 0 and counts each pause and resume", () => {
    expect(readUpdateRevision(database)).toBe("0");
    commitPause(contextAt(), { ...pause, reason: "demo freeze" });
    expect(readUpdateRevision(database)).toBe("1");
    commitPause(contextAt(), {
      commandId: "command_resume_1",
      method: "node.update.resume",
    });
    expect(readUpdateRevision(database)).toBe("2");
  });

  it("stores the reason in the receipt and the event", () => {
    commitPause(contextAt(), { ...pause, reason: "demo freeze" });
    expect(receipts("node.update.pause")).toEqual([
      { resultJson: JSON.stringify({ paused: true, reason: "demo freeze" }) },
    ]);
    expect(
      database
        .prepare(
          "SELECT event_type AS eventType, payload_json AS payloadJson FROM domain_events",
        )
        .all(),
    ).toEqual([
      {
        eventType: "node.update.paused",
        payloadJson: JSON.stringify({ reason: "demo freeze" }),
      },
    ]);
  });

  it("finds the receipt of a retry, and none for another command or reason", () => {
    const first = commitPause(contextAt(), { ...pause, reason: "demo freeze" });
    expect(
      findPauseReceipt(contextAt(), { ...pause, reason: "demo freeze" }),
    ).toMatchObject({ duplicate: true, receiptId: first.receiptId });
    expect(
      findPauseReceipt(contextAt(), {
        commandId: "command_pause_2",
        method: "node.update.pause",
        reason: "demo freeze",
      }),
    ).toBeUndefined();
    expect(
      refused(() =>
        findPauseReceipt(contextAt(), { ...pause, reason: "another reason" }),
      ),
    ).toBe("storage_conflict");
  });

  it("does not stale a rollback preview", () => {
    const shown = preview();
    commitPause(contextAt(), pause);
    expect(confirm(contextAt(), shown).duplicate).toBe(false);
  });
});

/** What the Node's writer does for a change: match a retry, then commit. */
const apply = (context: NodeUpdateStoreContext, command: PolicyCommand) =>
  findPolicyReceipt(context, command) ?? commitPolicy(context, command);

describe("policy receipts", () => {
  const change = {
    commandId: "command_policy_1",
    revision: "0",
    value: "notify",
  } as const;

  it("starts at revision 0 and counts each change, the same value again included", () => {
    expect(readPolicyRevision(database)).toBe("0");
    apply(contextAt(), change);
    expect(readPolicyRevision(database)).toBe("1");
    apply(contextAt(), {
      commandId: "command_policy_2",
      revision: "1",
      value: "notify",
    });
    expect(readPolicyRevision(database)).toBe("2");
  });

  it("keeps the policy's revision apart from the pause's", () => {
    apply(contextAt(), change);
    expect(readUpdateRevision(database)).toBe("0");
    commitPause(contextAt(), {
      commandId: "command_pause_1",
      method: "node.update.pause",
    });
    expect(readPolicyRevision(database)).toBe("1");
    expect(
      apply(contextAt(), {
        commandId: "command_policy_2",
        revision: "1",
        value: "manual",
      }).duplicate,
    ).toBe(false);
  });

  it("stores the value in the receipt and in an event on its own stream", () => {
    apply(contextAt(), change);
    expect(receipts("node.update.policy.set")).toEqual([
      { resultJson: JSON.stringify({ value: "notify" }) },
    ]);
    expect(
      database
        .prepare(
          "SELECT event_type AS eventType, aggregate_id AS aggregateId, payload_json AS payloadJson FROM domain_events",
        )
        .all(),
    ).toEqual([
      {
        aggregateId: "update-policy",
        eventType: "node.update.policy-set",
        payloadJson: JSON.stringify({ value: "notify" }),
      },
    ]);
  });

  it("replays an exact retry as the same receipt, even after the revision moved on", () => {
    const first = apply(contextAt(), change);
    apply(contextAt(), {
      commandId: "command_policy_2",
      revision: "1",
      value: "manual",
    });
    const again = apply(contextAt(), change);
    expect(again).toMatchObject({
      duplicate: true,
      receiptId: first.receiptId,
    });
    expect(receipts("node.update.policy.set")).toHaveLength(2);
  });

  it("marks a stale revision retryable, as the journal's own compare-and-set does", () => {
    apply(contextAt(), change);
    const stale = { ...change, commandId: "command_policy_2" };
    expect(() => findPolicyReceipt(contextAt(), stale)).toThrow(
      expect.objectContaining({ code: "storage_conflict", retryable: true }),
    );
  });

  it("refuses a revision that is not the current one, before anything is applied", () => {
    apply(contextAt(), change);
    const stale = { ...change, commandId: "command_policy_2" };
    expect(refused(() => findPolicyReceipt(contextAt(), stale))).toBe(
      "storage_conflict",
    );
    expect(refused(() => apply(contextAt(), stale))).toBe("storage_conflict");
    expect(
      refused(() =>
        findPolicyReceipt(contextAt(), {
          ...stale,
          revision: "5",
        }),
      ),
    ).toBe("storage_conflict");
    expect(receipts("node.update.policy.set")).toHaveLength(1);
  });

  it("refuses the commit when the revision moved between the lookup and the commit", () => {
    apply(contextAt(), change);
    expect(
      refused(() =>
        commitPolicy(contextAt(), { ...change, commandId: "command_policy_2" }),
      ),
    ).toBe("storage_conflict");
    expect(receipts("node.update.policy.set")).toHaveLength(1);
  });

  it("refuses a reused command ID with another value", () => {
    apply(contextAt(), change);
    expect(
      refused(() => apply(contextAt(), { ...change, value: "manual" })),
    ).toBe("storage_conflict");
    expect(receipts("node.update.policy.set")).toHaveLength(1);
  });

  it("keeps one actor's receipt from answering another's command", () => {
    apply(contextAt(), change);
    expect(refused(() => apply(contextAt(NOW, "actor_other"), change))).toBe(
      "storage_conflict",
    );
  });
});
