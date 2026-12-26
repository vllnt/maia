import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  confirmPairing,
  digestPairingSecret,
  endPanelSession,
  type PairingChange,
  type PairingStoreContext,
  panelSessionSecret,
  previewPairing,
  redeemPairing,
  resolvePairingDigest,
  resolvePairingSecret,
  showPairings,
  startPanelSession,
} from "./store.js";

const PROOF_KEY = new Uint8Array(32).fill(7);
const NOW = "2026-11-19T10:00:00.000Z";
const AFTER_PREVIEW = "2026-11-19T10:01:00.000Z";
const AFTER_CODE = "2026-11-19T10:11:00.000Z";
const AFTER_CREDENTIAL = "2027-02-18T10:00:00.000Z";
const OPERATOR = "actor_local_user";
const CREATE_READER: PairingChange = { kind: "create", role: "reader" };

let database: DatabaseSync;
let counter = 0;
beforeEach(() => {
  database = makeSessionTestDatabase();
  counter = 0;
});

// A counter stands in for the random mint: every ID and secret is predictable and 43 characters.
const mint = {
  id: () => `pairing_${String((counter += 1)).padStart(2, "0")}`,
  secret: () =>
    `secret${String((counter += 1)).padStart(2, "0")}`.padEnd(43, "x"),
};

const contextAt = (
  sampleNow = NOW,
  actorId = OPERATOR,
): PairingStoreContext => ({
  actorId,
  database,
  mint,
  proofKey: PROOF_KEY,
  sampleNow: () => sampleNow,
});

const refusal = (action: () => unknown): NodeRuntimeError => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error;
    throw error;
  }
  throw new Error("The action was not refused.");
};

const create = (commandId = "command_create_1", role = CREATE_READER) => {
  const shown = previewPairing(contextAt(), { change: role, commandId });
  const receipt = confirmPairing(contextAt(), shown);
  if (receipt.code === undefined) throw new Error("No code was returned.");
  return { code: receipt.code, pairingId: receipt.pairingId, receipt };
};

const redeem = (pairingId: string, now = NOW, commandId = "command_use_1") =>
  redeemPairing(contextAt(now), { clientId: "laptop", commandId, pairingId });

const revoke = (pairingId: string, commandId = "command_revoke_1") => {
  const shown = previewPairing(contextAt(), {
    change: { kind: "revoke", pairingId },
    commandId,
  });
  return confirmPairing(contextAt(), shown);
};

const resolve = (secret: string, now = NOW) =>
  resolvePairingSecret(database, secret, now);

const storedText = (): string =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((table) =>
      JSON.stringify(
        database.prepare(`SELECT * FROM "${String(table.name)}"`).all(),
      ),
    )
    .join("\n");

describe("pairing store: create and show", () => {
  it("creates a pending pairing for one role and returns its code once", () => {
    const { code, pairingId, receipt } = create();
    expect(receipt).toMatchObject({
      expiresAt: "2026-11-19T10:10:00.000Z",
      replayed: false,
      revision: "1",
      role: "reader",
      state: "pending",
    });
    expect(code).toHaveLength(43);
    expect(showPairings(database, NOW)).toEqual([
      {
        createdAt: NOW,
        expiresAt: "2026-11-19T10:10:00.000Z",
        pairingId,
        role: "reader",
        state: "pending",
      },
    ]);
  });

  it("replays an exact retry as the same receipt without the code", () => {
    const shown = previewPairing(contextAt(), {
      change: CREATE_READER,
      commandId: "command_create_1",
    });
    const first = confirmPairing(contextAt(), shown);
    const again = confirmPairing(contextAt(AFTER_CODE), shown);
    const { code: _code, ...rest } = first;
    expect(again).toEqual({ ...rest, replayed: true });
    expect(showPairings(database, NOW)).toHaveLength(1);
  });

  it("refuses a confirmation that no preview of this Node and actor made", () => {
    const shown = previewPairing(contextAt(), {
      change: CREATE_READER,
      commandId: "command_create_1",
    });
    const wrong = [
      { ...shown, proof: "forged" },
      { ...shown, change: { kind: "create", role: "operator" } as const },
    ];
    wrong.forEach((request) => {
      expect(refusal(() => confirmPairing(contextAt(), request)).code).toBe(
        "storage_conflict",
      );
    });
    expect(
      refusal(() => confirmPairing(contextAt(NOW, "actor_other"), shown)).code,
    ).toBe("storage_conflict");
    expect(
      refusal(() => confirmPairing(contextAt(AFTER_PREVIEW), shown)).code,
    ).toBe("storage_conflict");
    expect(showPairings(database, NOW)).toEqual([]);
  });
});

describe("pairing store: redeem and use", () => {
  it("redeems a code once into a credential for one client and one role", () => {
    const { code, pairingId } = create();
    expect(resolve(code)).toMatchObject({ kind: "code", pairingId });
    const redeemed = redeem(pairingId);
    expect(redeemed).toMatchObject({
      clientId: "laptop",
      expiresAt: "2027-02-17T10:00:00.000Z",
      pairingId,
      replayed: false,
      role: "reader",
    });
    const credential = redeemed.credential ?? "";
    expect(credential).toHaveLength(43);
    expect(credential).not.toBe(code);
    expect(resolve(credential)).toEqual({
      clientId: "laptop",
      expiresAt: "2027-02-17T10:00:00.000Z",
      kind: "credential",
      pairingId,
      role: "reader",
    });
    expect(showPairings(database, NOW)).toMatchObject([
      { clientId: "laptop", pairingId, state: "active" },
    ]);
  });

  it("refuses a used code before any change, naming why", () => {
    const { code, pairingId } = create();
    redeem(pairingId);
    const before = storedText();
    const error = refusal(() => resolve(code));
    expect(error.code).toBe("authentication_failed");
    expect(error.message).toBe("The pairing code was used already.");
    expect(storedText()).toBe(before);
  });

  it("matches a second redemption of the same pairing to no row, even past the code check", () => {
    const { pairingId } = create();
    const first = redeem(pairingId).credential ?? "";
    const before = storedText();
    const error = refusal(() => redeem(pairingId, NOW, "command_use_2"));
    expect(error.code).toBe("storage_conflict");
    expect(storedText()).toBe(before);
    expect(resolve(first)).toMatchObject({ kind: "credential", pairingId });
  });

  it("refuses an expired code, naming why, and never redeems it", () => {
    const { code, pairingId } = create();
    const error = refusal(() => resolve(code, AFTER_CODE));
    expect(error.message).toBe(
      "The pairing code has expired. Ask for a new one.",
    );
    const before = storedText();
    expect(refusal(() => redeem(pairingId, AFTER_CODE)).code).toBe(
      "storage_conflict",
    );
    expect(storedText()).toBe(before);
    expect(showPairings(database, AFTER_CODE)).toMatchObject([
      { pairingId, state: "expired" },
    ]);
  });

  it("replays a retried redemption without the credential", () => {
    const { pairingId } = create();
    const first = redeem(pairingId);
    const again = redeem(pairingId);
    const { credential: _credential, ...rest } = first;
    expect(again).toEqual({ ...rest, replayed: true });
  });

  it("refuses an unknown secret and an expired credential, naming why", () => {
    expect(refusal(() => resolve("z".repeat(43))).message).toBe(
      "The pairing secret is not valid.",
    );
    const { pairingId } = create();
    const credential = redeem(pairingId).credential ?? "";
    expect(refusal(() => resolve(credential, AFTER_CREDENTIAL)).message).toBe(
      "The pairing credential has expired. Pair this client again.",
    );
  });
});

describe("pairing store: revoke", () => {
  it("revokes a credential by its exact ID and refuses it afterward", () => {
    const { pairingId } = create();
    const credential = redeem(pairingId).credential ?? "";
    expect(revoke(pairingId)).toMatchObject({
      pairingId,
      replayed: false,
      state: "revoked",
    });
    const error = refusal(() => resolve(credential));
    expect(error.code).toBe("authentication_failed");
    expect(error.message).toBe("The pairing credential was revoked.");
    expect(showPairings(database, NOW)).toMatchObject([
      { pairingId, state: "revoked" },
    ]);
  });

  it("revokes a code before its use, so the code stops working", () => {
    const { code, pairingId } = create();
    revoke(pairingId);
    expect(refusal(() => resolve(code)).message).toBe(
      "The pairing was revoked before its code was used.",
    );
  });

  it("refuses to revoke an unknown or an already revoked pairing", () => {
    expect(
      refusal(() =>
        previewPairing(contextAt(), {
          change: { kind: "revoke", pairingId: "pairing_missing" },
          commandId: "command_revoke_1",
        }),
      ).code,
    ).toBe("resource_not_found");
    const { pairingId } = create();
    revoke(pairingId);
    expect(refusal(() => revoke(pairingId, "command_revoke_2")).code).toBe(
      "storage_conflict",
    );
  });

  it("refuses a revoke whose preview a redemption outdated", () => {
    const { pairingId } = create();
    const stale = previewPairing(contextAt(), {
      change: { kind: "revoke", pairingId },
      commandId: "command_revoke_1",
    });
    const credential = redeem(pairingId).credential ?? "";
    expect(refusal(() => confirmPairing(contextAt(), stale)).code).toBe(
      "storage_conflict",
    );
    expect(resolve(credential)).toMatchObject({ kind: "credential" });
  });

  it("replays a retried revoke as the same receipt", () => {
    const { pairingId } = create();
    const shown = previewPairing(contextAt(), {
      change: { kind: "revoke", pairingId },
      commandId: "command_revoke_1",
    });
    const first = confirmPairing(contextAt(), shown);
    expect(confirmPairing(contextAt(AFTER_CODE), shown)).toEqual({
      ...first,
      replayed: true,
    });
  });
});

describe("pairing store: secrets stay out of storage", () => {
  it("keeps digests of the code and the credential and never their values", () => {
    const { code, pairingId } = create();
    const credential = redeem(pairingId).credential ?? "";
    const text = storedText();
    expect(text).not.toContain(code);
    expect(text).not.toContain(credential);
    expect(text).toContain(digestPairingSecret(code));
    expect(text).toContain(digestPairingSecret(credential));
    revoke(pairingId);
    expect(storedText()).not.toContain(credential);
  });
});

const signInPanel = () => {
  const { code, pairingId } = create("command_create_1", {
    kind: "create",
    role: "operator",
  });
  return { code, pairingId, session: startPanelSession(contextAt(), code) };
};

const digestOf = (session: { cookie: string; session: string }) =>
  digestPairingSecret(panelSessionSecret(session.cookie, session.session));

describe("pairing store: panel sessions (#389)", () => {
  it("redeems a code for two halves that resolve together for 12 hours, never alone", () => {
    const { pairingId, session } = signInPanel();
    expect(session).toMatchObject({
      clientId: expect.stringMatching(/^panel_/u),
      expiresAt: "2026-11-19T22:00:00.000Z",
      pairingId,
      role: "operator",
    });
    expect(
      resolvePairingDigest(database, digestOf(session), NOW),
    ).toMatchObject({ kind: "credential", pairingId, role: "operator" });
    [session.cookie, session.session].forEach((half) => {
      expect(refusal(() => resolve(half)).code).toBe("authentication_failed");
    });
    expect(
      refusal(() =>
        resolvePairingDigest(
          database,
          digestOf(session),
          "2026-11-19T22:00:00.000Z",
        ),
      ).message,
    ).toContain("expired");
  });

  it("uses the code once: a second sign-in with it fails", () => {
    const { code } = signInPanel();
    expect(
      refusal(() => startPanelSession(contextAt(), code)).message,
    ).toContain("used already");
  });

  it("refuses a code past its 10 minutes", () => {
    const { code } = create("command_create_1", {
      kind: "create",
      role: "operator",
    });
    expect(
      refusal(() => startPanelSession(contextAt(AFTER_CODE), code)).message,
    ).toContain("expired");
  });

  it("signs out by revoking the pairing, with a receipt, once", () => {
    const { pairingId, session } = signInPanel();
    expect(endPanelSession(contextAt(), digestOf(session))).toMatchObject({
      pairingId,
      replayed: false,
      role: "operator",
      state: "revoked",
    });
    expect(
      refusal(() => resolvePairingDigest(database, digestOf(session), NOW))
        .message,
    ).toContain("revoked");
    expect(
      refusal(() => endPanelSession(contextAt(), digestOf(session))).code,
    ).toBe("authentication_failed");
  });

  it("keeps the digest of the joined halves and neither half", () => {
    const { session } = signInPanel();
    const text = storedText();
    expect(text).not.toContain(session.cookie);
    expect(text).not.toContain(session.session);
    expect(text).toContain(digestOf(session));
  });
});
