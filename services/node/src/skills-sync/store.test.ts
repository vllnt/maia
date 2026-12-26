import type { DatabaseSync } from "node:sqlite";

import {
  SKILLS_SYNC_AGGREGATE_TYPE,
  SKILLS_SYNC_LIMITS,
} from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { listObservationRecords } from "../events/index.js";
import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";
import { setOf, skillFolder } from "../testing/storage/index.js";

import { pinOf, verifySet } from "./session-skills/index.js";
import {
  admitConfirmation,
  mintConfirmation,
  readSkillsSyncState,
  recordPin,
  type SkillsSyncConfirmation,
  type StoredPin,
} from "./store.js";

const PROOF_KEY = new Uint8Array(32).fill(7);
const NOW = "2026-11-03T09:00:00.000Z";
const AFTER_EXPIRY = "2026-11-03T09:05:00.000Z";
const WORKSPACE = "team";

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
});

const contextAt = (
  sampleNow = NOW,
  actorId = "actor_local_user",
  key = PROOF_KEY,
) => ({
  actorId,
  database,
  proofKey: key,
  sampleNow: () => sampleNow,
});

const applyOf = (text: string) => ({
  kind: "apply" as const,
  set: setOf({ review: skillFolder(text) }),
});
const storedOf = (text: string, previousDigest?: string): StoredPin => ({
  kind: "apply",
  pin: pinOf(verifySet(applyOf(text).set)),
  ...(previousDigest === undefined ? {} : { previousDigest }),
});

const confirmationFor = (
  change: SkillsSyncConfirmation["change"],
  commandId = "command_skills_1",
  workspace = WORKSPACE,
): SkillsSyncConfirmation => {
  const revision = readSkillsSyncState(database, workspace).revision;
  return {
    change,
    ...mintConfirmation(contextAt(), {
      change,
      commandId,
      revision,
      workspace,
    }),
  };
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

/** A preview, its admission and the pin it records, as one confirmation does. */
const confirm = (text: string, commandId: string, previousDigest?: string) => {
  const request = confirmationFor(applyOf(text), commandId);
  expect(admitConfirmation(contextAt(), request)).toBeUndefined();
  return recordPin(contextAt(), request, storedOf(text, previousDigest));
};

/** Every change record the journal holds, each as its type, ID and revision. */
const signals = () =>
  listObservationRecords(database, { afterCursor: "0", limit: 16 }).map(
    ({ aggregateId, aggregateRevision, aggregateType }) =>
      `${aggregateType} ${aggregateId} ${aggregateRevision}`,
  );

describe("skills sync store", () => {
  it("signals the Workspace's stream once per recorded pin, and never for a preview, a replay or a stale confirmation (OBS-1)", () => {
    const request = confirmationFor(applyOf("Review."));
    const late = confirmationFor(applyOf("Review."), "command_skills_2");
    expect(admitConfirmation(contextAt(), request)).toBeUndefined();
    expect(signals()).toEqual([]);

    recordPin(contextAt(), request, storedOf("Review."));
    const once = [`${SKILLS_SYNC_AGGREGATE_TYPE} sync.${WORKSPACE} 1`];
    expect(signals()).toEqual(once);
    expect(recordPin(contextAt(), request, storedOf("Review.")).replayed).toBe(
      true,
    );
    expect(
      refused(() => recordPin(contextAt(), late, storedOf("Review."))),
    ).not.toBe("");
    expect(signals()).toEqual(once);
  });

  it("has no pin at revision 0", () => {
    expect(readSkillsSyncState(database, WORKSPACE)).toEqual({ revision: "0" });
  });

  it("records the pin of a confirmed set with a receipt and reads it back", () => {
    const receipt = confirm("one", "command_skills_1");
    expect(receipt).toMatchObject({
      digest: storedOf("one").pin.digest,
      kind: "apply",
      replayed: false,
      revision: "1",
      workspace: WORKSPACE,
    });
    expect(receipt.receiptId).not.toBe("");
    expect(readSkillsSyncState(database, WORKSPACE)).toEqual({
      current: storedOf("one"),
      revision: "1",
    });
  });

  it("keeps the pin before the current one, and a Workspace apart from another", () => {
    confirm("one", "command_skills_1");
    confirm("two", "command_skills_2", storedOf("one").pin.digest);
    const state = readSkillsSyncState(database, WORKSPACE);
    expect(state).toMatchObject({
      current: { previousDigest: storedOf("one").pin.digest },
      previous: storedOf("one"),
      revision: "2",
    });
    expect(readSkillsSyncState(database, "other")).toEqual({ revision: "0" });
  });

  it("refuses a proof that was changed, made for another actor, command, Workspace or change, or by another Node", () => {
    const shown = confirmationFor(applyOf("one"));
    const flipped = shown.proof.startsWith("A")
      ? `B${shown.proof.slice(1)}`
      : `A${shown.proof.slice(1)}`;
    expect(
      refused(() =>
        admitConfirmation(contextAt(), { ...shown, proof: flipped }),
      ),
    ).toBe("storage_conflict");
    expect(
      refused(() => admitConfirmation(contextAt(NOW, "actor_other"), shown)),
    ).toBe("storage_conflict");
    expect(
      refused(() =>
        admitConfirmation(contextAt(), {
          ...shown,
          commandId: "command_other",
        }),
      ),
    ).toBe("storage_conflict");
    expect(
      refused(() =>
        admitConfirmation(contextAt(), { ...shown, workspace: "other" }),
      ),
    ).toBe("storage_conflict");
    expect(
      refused(() =>
        admitConfirmation(contextAt(), { ...shown, change: applyOf("two") }),
      ),
    ).toBe("storage_conflict");
    expect(
      refused(() =>
        admitConfirmation(contextAt(), {
          ...shown,
          change: { kind: "rollback" },
        }),
      ),
    ).toBe("storage_conflict");
    expect(
      refused(() =>
        admitConfirmation(
          contextAt(NOW, "actor_local_user", new Uint8Array(32).fill(9)),
          shown,
        ),
      ),
    ).toBe("storage_conflict");
    expect(readSkillsSyncState(database, WORKSPACE).revision).toBe("0");
  });

  it("refuses an expired preview and a proof for another revision", () => {
    const shown = confirmationFor(applyOf("one"));
    expect(
      refused(() => admitConfirmation(contextAt(AFTER_EXPIRY), shown)),
    ).toBe("storage_conflict");
    expect(
      refused(() =>
        admitConfirmation(contextAt(), { ...shown, revision: "1" }),
      ),
    ).toBe("storage_conflict");
  });

  it("refuses a confirmation whose expiry was moved past the preview's", () => {
    const shown = confirmationFor(applyOf("one"));
    expect(
      refused(() =>
        admitConfirmation(contextAt(AFTER_EXPIRY), {
          ...shown,
          validUntil: "2026-11-03T10:00:00.000Z",
        }),
      ),
    ).toBe("storage_conflict");
    expect(readSkillsSyncState(database, WORKSPACE).revision).toBe("0");
  });

  it("refuses a confirmation that names another source commit than its preview", () => {
    const change = applyOf("one");
    const shown = confirmationFor(change);
    expect(
      refused(() =>
        admitConfirmation(contextAt(), {
          ...shown,
          change: {
            ...change,
            set: { ...change.set, source: { commit: "b".repeat(40) } },
          },
        }),
      ),
    ).toBe("storage_conflict");
    expect(readSkillsSyncState(database, WORKSPACE).revision).toBe("0");
  });

  it("replays an exact retry as the same receipt, even after the preview expired", () => {
    const request = confirmationFor(applyOf("one"));
    admitConfirmation(contextAt(), request);
    const first = recordPin(contextAt(), request, storedOf("one"));
    const again = admitConfirmation(contextAt(AFTER_EXPIRY), request);
    expect(again).toEqual({ ...first, replayed: true });
    expect(readSkillsSyncState(database, WORKSPACE).revision).toBe("1");
  });

  it("refuses a command ID reused for another change", () => {
    const request = confirmationFor(applyOf("one"));
    recordPin(contextAt(), request, storedOf("one"));
    const reused = { ...request, change: applyOf("two") };
    expect(refused(() => admitConfirmation(contextAt(), reused))).not.toBe("");
    expect(readSkillsSyncState(database, WORKSPACE).revision).toBe("1");
  });

  it("commits only against the revision the preview saw", () => {
    const stale = confirmationFor(applyOf("one"), "command_stale");
    confirm("two", "command_skills_2");
    expect(refused(() => recordPin(contextAt(), stale, storedOf("one")))).toBe(
      "storage_conflict",
    );
    expect(readSkillsSyncState(database, WORKSPACE).revision).toBe("1");
  });

  it("holds the largest pin a set may carry inside the journal's result limit", () => {
    const skills = Array.from(
      { length: SKILLS_SYNC_LIMITS.skills },
      (_, index) => ({
        digest: `sha256:${"a".repeat(64)}`,
        files: Array.from(
          { length: SKILLS_SYNC_LIMITS.files / SKILLS_SYNC_LIMITS.skills },
          (__, file) => ({
            digest: `sha256:${"b".repeat(64)}`,
            path: `${"p".repeat(90)}${String(file)}.md`,
          }),
        ),
        name: `${"n".repeat(60)}${String(index).padStart(3, "0")}`,
      }),
    );
    const stored: StoredPin = {
      kind: "apply",
      pin: {
        digest: `sha256:${"c".repeat(64)}`,
        skills,
        source: { commit: "d".repeat(64) },
      },
      previousDigest: `sha256:${"e".repeat(64)}`,
    };
    const largest = JSON.stringify(stored).length;
    expect(largest).toBeLessThan(64 * 1024);
    // The fixture sits near the largest set the limits allow, so the cap keeps its headroom.
    expect(largest).toBeGreaterThan(40 * 1024);
    const request = confirmationFor({ kind: "rollback" }, "command_largest");
    recordPin(contextAt(), request, stored);
    expect(readSkillsSyncState(database, WORKSPACE).current).toEqual(stored);
  });
});
