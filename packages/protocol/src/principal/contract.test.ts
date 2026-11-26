import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  BOT_ROLE_SESSION_GRANTS,
  botConfirmationRequiredSchema,
  principalConfirmParametersSchema,
  principalConfirmResultSchema,
  principalPreviewParametersSchema,
  principalShowResultSchema,
} from "./index.js";

const TOKEN = "A".repeat(43);
const confirmation = {
  change: { kind: "create", name: "front-desk", role: "reader" },
  commandId: "cmd-1",
  inputDigest: "a".repeat(64),
  proof: "A".repeat(43),
  revision: "0",
  validUntil: "2026-11-24T10:00:30.000Z",
};
const created = {
  method: "node.principal.confirm",
  name: "front-desk",
  principalId: "principal_1",
  receiptId: "receipt_1",
  replayed: false,
  revision: "1",
  role: "reader",
  state: "active",
};

describe("principal contract", () => {
  it("previews a new bot with a name and one role, or the end of one bot by its exact ID", () => {
    [
      { kind: "create", name: "front-desk", role: "operator" },
      { kind: "create", name: "a", role: "reader" },
      { kind: "revoke", principalId: "principal_1" },
    ].forEach((change) => {
      expect(
        principalPreviewParametersSchema.safeParse({
          change,
          commandId: "cmd-1",
        }).success,
      ).toBe(true);
    });
  });

  it("refuses a role that does not exist, a name outside the grammar and a change that names both", () => {
    [
      { kind: "create", name: "front-desk", role: "admin" },
      { kind: "create", name: "front-desk" },
      { kind: "create", role: "reader" },
      { kind: "create", name: "Front-Desk", role: "reader" },
      { kind: "create", name: "1bot", role: "reader" },
      { kind: "create", name: "bot name", role: "reader" },
      { kind: "create", name: "a".repeat(33), role: "reader" },
      { kind: "revoke" },
      { kind: "revoke", principalId: "" },
      { kind: "revoke", principalId: "principal_1", role: "reader" },
    ].forEach((change) => {
      expect(
        principalPreviewParametersSchema.safeParse({
          change,
          commandId: "cmd-1",
        }).success,
      ).toBe(false);
    });
  });

  it("carries the proof of a preview into the confirmation that repeats it", () => {
    expect(
      principalConfirmParametersSchema.safeParse(confirmation).success,
    ).toBe(true);
    expect(
      principalConfirmParametersSchema.safeParse({
        ...confirmation,
        proof: "short",
      }).success,
    ).toBe(false);
  });

  it("shows the token of a new bot once and never carries a digest or a second secret", () => {
    expect(
      principalConfirmResultSchema.safeParse({ ...created, token: TOKEN })
        .success,
    ).toBe(true);
    expect(
      principalConfirmResultSchema.safeParse({ ...created, replayed: true })
        .success,
    ).toBe(true);
    expect(
      principalConfirmResultSchema.safeParse({ ...created, token: "short" })
        .success,
    ).toBe(false);
    ["tokenDigest", "credential", "code"].forEach((key) => {
      expect(
        principalConfirmResultSchema.safeParse({ ...created, [key]: TOKEN })
          .success,
      ).toBe(false);
    });
  });

  it("lists principals without any digest or token field", () => {
    const principal = {
      createdAt: "2026-11-24T10:00:00.000Z",
      kind: "bot",
      name: "front-desk",
      principalId: "principal_1",
      role: "reader",
      state: "active",
    };
    expect(
      principalShowResultSchema.safeParse({
        method: "node.principal.show",
        principals: [
          principal,
          {
            ...principal,
            revokedAt: "2026-11-24T11:00:00.000Z",
            state: "revoked",
          },
        ],
      }).success,
    ).toBe(true);
    ["token", "tokenDigest", "digest"].forEach((key) => {
      expect(
        principalShowResultSchema.safeParse({
          method: "node.principal.show",
          principals: [{ ...principal, [key]: "x" }],
        }).success,
      ).toBe(false);
    });
  });

  it("joins the Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.principal.show",
        parameters: {},
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.principal.preview",
        parameters: {
          change: { kind: "revoke", principalId: "principal_1" },
          commandId: "cmd-1",
        },
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({ ...created, token: TOKEN })
        .success,
    ).toBe(true);
  });

  it("answers a bot's change with a confirmation request that holds no receipt", () => {
    const required = {
      confirmation: { by: "person", itemId: `inbox_${"c".repeat(32)}` },
      operation: "session.archive",
      preview: {
        expiresAt: "2026-11-27T10:00:00.000Z",
        input: { commandId: "cmd-1", sessionId: "session_1" },
        inputDigest: "b".repeat(64),
        requestDigest: `sha256:${"d".repeat(64)}`,
        targets: [{ id: "session_1", type: "session" }],
      },
      principalId: "principal_1",
      status: "confirmation_required",
    };
    expect(botConfirmationRequiredSchema.safeParse(required).success).toBe(
      true,
    );
    ["receiptId", "receipt", "result"].forEach((key) => {
      expect(
        botConfirmationRequiredSchema.safeParse({ ...required, [key]: "x" })
          .success,
      ).toBe(false);
    });
    expect(
      botConfirmationRequiredSchema.safeParse({
        ...required,
        confirmation: { ...required.confirmation, by: "bot" },
      }).success,
    ).toBe(false);
    // B4: the answer names the inbox item a person confirms, never none.
    expect(
      botConfirmationRequiredSchema.safeParse({
        ...required,
        confirmation: { by: "person" },
      }).success,
    ).toBe(false);
    expect(
      botConfirmationRequiredSchema.safeParse({
        ...required,
        status: "executed",
      }).success,
    ).toBe(false);
  });

  it("grants no bot role host authority, so no permission mode either (B4, D-180)", () => {
    expect(BOT_ROLE_SESSION_GRANTS).toEqual({
      operator: { hostAuthority: false },
      reader: { hostAuthority: false },
    });
  });
});
