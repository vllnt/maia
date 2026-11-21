import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  pairingConfirmParametersSchema,
  pairingConfirmResultSchema,
  pairingPreviewParametersSchema,
  pairingRedeemParametersSchema,
  pairingRedeemResultSchema,
  pairingShowResultSchema,
} from "./index.js";

const CODE = "A".repeat(43);
const CREDENTIAL = "B".repeat(43);
const confirmation = {
  change: { kind: "create", role: "reader" },
  commandId: "cmd-1",
  inputDigest: "a".repeat(64),
  proof: "A".repeat(43),
  revision: "0",
  validUntil: "2026-11-19T10:00:30.000Z",
};
const redeemed = {
  clientId: "laptop",
  expiresAt: "2027-02-17T10:00:00.000Z",
  method: "node.pairing.redeem",
  pairingId: "pairing_1",
  receiptId: "receipt_1",
  replayed: false,
  role: "reader",
};

describe("pairing contract", () => {
  it("previews a new code for one role or the end of one pairing by its exact ID", () => {
    [
      { kind: "create", role: "operator" },
      { kind: "create", role: "reader" },
      { kind: "revoke", pairingId: "pairing_1" },
    ].forEach((change) => {
      expect(
        pairingPreviewParametersSchema.safeParse({
          change,
          commandId: "cmd-1",
        }).success,
      ).toBe(true);
    });
  });

  it("refuses a role that does not exist, a revoke without an exact ID and a change that names both", () => {
    [
      { kind: "create", role: "admin" },
      { kind: "create" },
      { kind: "revoke" },
      { kind: "revoke", pairingId: "" },
      { kind: "revoke", pairingId: "pairing_1", role: "reader" },
    ].forEach((change) => {
      expect(
        pairingPreviewParametersSchema.safeParse({
          change,
          commandId: "cmd-1",
        }).success,
      ).toBe(false);
    });
  });

  it("carries the proof of a preview into the confirmation that repeats it", () => {
    expect(pairingConfirmParametersSchema.safeParse(confirmation).success).toBe(
      true,
    );
    expect(
      pairingConfirmParametersSchema.safeParse({
        ...confirmation,
        proof: "short",
      }).success,
    ).toBe(false);
  });

  it("shows the code of a new pairing once and never carries a credential in a confirmation", () => {
    const result = {
      code: CODE,
      expiresAt: "2026-11-19T10:10:00.000Z",
      method: "node.pairing.confirm",
      pairingId: "pairing_1",
      receiptId: "receipt_1",
      replayed: false,
      revision: "1",
      role: "reader",
      state: "pending",
    };
    expect(pairingConfirmResultSchema.safeParse(result).success).toBe(true);
    const { code: _code, ...replay } = result;
    expect(
      pairingConfirmResultSchema.safeParse({ ...replay, replayed: true })
        .success,
    ).toBe(true);
    expect(
      pairingConfirmResultSchema.safeParse({
        ...result,
        credential: CREDENTIAL,
      }).success,
    ).toBe(false);
    expect(
      pairingConfirmResultSchema.safeParse({ ...result, code: "short" })
        .success,
    ).toBe(false);
  });

  it("redeems with a client ID and returns the credential once", () => {
    expect(
      pairingRedeemParametersSchema.safeParse({
        clientId: "laptop",
        commandId: "cmd-2",
      }).success,
    ).toBe(true);
    expect(
      pairingRedeemParametersSchema.safeParse({ commandId: "cmd-2" }).success,
    ).toBe(false);
    expect(
      pairingRedeemParametersSchema.safeParse({
        clientId: "laptop",
        code: CODE,
        commandId: "cmd-2",
      }).success,
    ).toBe(false);
    expect(
      pairingRedeemResultSchema.safeParse({
        ...redeemed,
        credential: CREDENTIAL,
      }).success,
    ).toBe(true);
    expect(
      pairingRedeemResultSchema.safeParse({ ...redeemed, replayed: true })
        .success,
    ).toBe(true);
    expect(
      pairingRedeemResultSchema.safeParse({ ...redeemed, credential: "short" })
        .success,
    ).toBe(false);
  });

  it("lists pairings without any digest, code or credential field", () => {
    const pairing = {
      createdAt: "2026-11-19T10:00:00.000Z",
      expiresAt: "2026-11-19T10:10:00.000Z",
      pairingId: "pairing_1",
      role: "reader",
      state: "pending",
    };
    expect(
      pairingShowResultSchema.safeParse({
        method: "node.pairing.show",
        pairings: [pairing],
      }).success,
    ).toBe(true);
    ["code", "credential", "credentialDigest", "codeDigest"].forEach((key) => {
      expect(
        pairingShowResultSchema.safeParse({
          method: "node.pairing.show",
          pairings: [{ ...pairing, [key]: "x" }],
        }).success,
      ).toBe(false);
    });
  });

  it("joins the Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.pairing.redeem",
        parameters: { clientId: "laptop", commandId: "cmd-2" },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.pairing.show",
        parameters: {},
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        ...redeemed,
        credential: CREDENTIAL,
      }).success,
    ).toBe(true);
  });
});
