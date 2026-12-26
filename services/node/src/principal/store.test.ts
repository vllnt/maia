import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  confirmPrincipal,
  digestBotToken,
  previewPrincipal,
  type PrincipalChange,
  type PrincipalStoreContext,
  resolveBotToken,
  showPrincipals,
} from "./store.js";

const PROOF_KEY = new Uint8Array(32).fill(7);
const NOW = "2026-11-24T10:00:00.000Z";
const AFTER_PREVIEW = "2026-11-24T10:01:00.000Z";
const OPERATOR = "actor_local_user";
const FRONT_DESK: PrincipalChange = {
  kind: "create",
  name: "front-desk",
  role: "reader",
};

let database: DatabaseSync;
let counter = 0;
beforeEach(() => {
  database = makeSessionTestDatabase();
  counter = 0;
});

// A counter stands in for the random mint: every ID and token is predictable, and a token is 43 characters.
const mint = {
  id: () => `principal_${String((counter += 1)).padStart(2, "0")}`,
  secret: () =>
    `token${String((counter += 1)).padStart(2, "0")}`.padEnd(43, "x"),
};

const contextAt = (
  sampleNow = NOW,
  actorId = OPERATOR,
): PrincipalStoreContext => ({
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

const create = (
  change: PrincipalChange = FRONT_DESK,
  commandId = "command_create_1",
) => {
  const shown = previewPrincipal(contextAt(), { change, commandId });
  const receipt = confirmPrincipal(contextAt(), shown);
  if (receipt.token === undefined) throw new Error("No token was returned.");
  return { principalId: receipt.principalId, receipt, token: receipt.token };
};

const revoke = (principalId: string, commandId = "command_revoke_1") => {
  const shown = previewPrincipal(contextAt(), {
    change: { kind: "revoke", principalId },
    commandId,
  });
  return confirmPrincipal(contextAt(), shown);
};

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

describe("principal store: create and show", () => {
  it("creates an active bot for one role and returns its token once", () => {
    const { principalId, receipt, token } = create();
    expect(receipt).toMatchObject({
      name: "front-desk",
      replayed: false,
      revision: "1",
      role: "reader",
      state: "active",
    });
    expect(token).toHaveLength(43);
    expect(showPrincipals(database)).toEqual([
      {
        createdAt: NOW,
        kind: "bot",
        name: "front-desk",
        principalId,
        role: "reader",
        state: "active",
      },
    ]);
  });

  it("keeps the digest of a token and never the token, in a row, a receipt or an event", () => {
    const { token } = create();
    expect(storedText()).not.toContain(token);
    expect(storedText()).toContain(digestBotToken(token));
    expect(JSON.stringify(showPrincipals(database))).not.toContain(token);
  });

  it("replays an exact retry as the same receipt without the token", () => {
    const shown = previewPrincipal(contextAt(), {
      change: FRONT_DESK,
      commandId: "command_create_1",
    });
    const first = confirmPrincipal(contextAt(), shown);
    const again = confirmPrincipal(contextAt(AFTER_PREVIEW), shown);
    const { token: _token, ...rest } = first;
    expect(again).toEqual({ ...rest, replayed: true });
    expect(showPrincipals(database)).toHaveLength(1);
  });

  it("refuses a confirmation that no preview of this Node and actor made", () => {
    const shown = previewPrincipal(contextAt(), {
      change: FRONT_DESK,
      commandId: "command_create_1",
    });
    const wrong = [
      { ...shown, proof: "forged" },
      { ...shown, change: { ...FRONT_DESK, role: "operator" } as const },
      { ...shown, change: { ...FRONT_DESK, name: "other" } as const },
    ];
    wrong.forEach((request) => {
      expect(refusal(() => confirmPrincipal(contextAt(), request)).code).toBe(
        "storage_conflict",
      );
    });
    expect(
      refusal(() => confirmPrincipal(contextAt(NOW, "actor_other"), shown))
        .code,
    ).toBe("storage_conflict");
    expect(
      refusal(() => confirmPrincipal(contextAt(AFTER_PREVIEW), shown)).code,
    ).toBe("storage_conflict");
    expect(showPrincipals(database)).toEqual([]);
  });
});

describe("principal store: names", () => {
  it("refuses the name of an active bot at the preview and at the commit", () => {
    create();
    expect(
      refusal(() =>
        previewPrincipal(contextAt(), {
          change: FRONT_DESK,
          commandId: "command_create_2",
        }),
      ).code,
    ).toBe("storage_conflict");
    expect(showPrincipals(database)).toHaveLength(1);
  });

  it("refuses a name taken between a preview and its confirmation", () => {
    const early = previewPrincipal(contextAt(), {
      change: FRONT_DESK,
      commandId: "command_create_1",
    });
    create(FRONT_DESK, "command_create_2");
    expect(refusal(() => confirmPrincipal(contextAt(), early)).code).toBe(
      "storage_conflict",
    );
    expect(showPrincipals(database)).toHaveLength(1);
  });

  it("frees the name of a revoked bot and keeps the revoked bot as evidence", () => {
    const first = create();
    revoke(first.principalId);
    const second = create(FRONT_DESK, "command_create_2");
    expect(second.principalId).not.toBe(first.principalId);
    // Both bots share one sampled instant, so the order of the listing is not the subject here.
    const listed = showPrincipals(database);
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          principalId: second.principalId,
          state: "active",
        }),
        expect.objectContaining({
          principalId: first.principalId,
          revokedAt: NOW,
          state: "revoked",
        }),
      ]),
    );
  });
});

describe("principal store: revoke", () => {
  it("revokes a bot by its exact ID and refuses its token afterward", () => {
    const { principalId, token } = create();
    expect(revoke(principalId)).toMatchObject({
      name: "front-desk",
      principalId,
      replayed: false,
      revision: "2",
      state: "revoked",
    });
    expect(refusal(() => resolveBotToken(database, token)).code).toBe(
      "authentication_failed",
    );
    expect(showPrincipals(database)).toMatchObject([
      { principalId, revokedAt: NOW, state: "revoked" },
    ]);
  });

  it("never carries a token in a revoke or its replay", () => {
    const { principalId, token } = create();
    const shown = previewPrincipal(contextAt(), {
      change: { kind: "revoke", principalId },
      commandId: "command_revoke_1",
    });
    const first = confirmPrincipal(contextAt(), shown);
    const again = confirmPrincipal(contextAt(), shown);
    expect(JSON.stringify([first, again])).not.toContain(token);
    expect(again).toMatchObject({ replayed: true, state: "revoked" });
  });

  it("refuses to revoke a bot twice or a bot that does not exist", () => {
    const { principalId } = create();
    revoke(principalId);
    expect(refusal(() => revoke(principalId, "command_revoke_2")).code).toBe(
      "storage_conflict",
    );
    expect(
      refusal(() => revoke("principal_nope", "command_revoke_3")).code,
    ).toBe("resource_not_found");
  });

  it("refuses a revoke that another change outran after its preview", () => {
    const { principalId } = create();
    const early = previewPrincipal(contextAt(), {
      change: { kind: "revoke", principalId },
      commandId: "command_revoke_1",
    });
    revoke(principalId, "command_revoke_2");
    expect(refusal(() => confirmPrincipal(contextAt(), early)).code).toBe(
      "storage_conflict",
    );
  });
});

describe("principal store: resolve a token", () => {
  it("resolves the token of an active bot to its ID, name and role", () => {
    const reader = create();
    const operator = create(
      { kind: "create", name: "back-office", role: "operator" },
      "command_create_2",
    );
    expect(resolveBotToken(database, reader.token)).toEqual({
      name: "front-desk",
      principalId: reader.principalId,
      role: "reader",
    });
    expect(resolveBotToken(database, operator.token)).toEqual({
      name: "back-office",
      principalId: operator.principalId,
      role: "operator",
    });
  });

  it("refuses an unknown, a malformed and a revoked token in the same words, and changes nothing", () => {
    const { principalId, token } = create();
    revoke(principalId);
    const before = storedText();
    const messages = [token, "z".repeat(43), "short", ""].map((candidate) => {
      const error = refusal(() => resolveBotToken(database, candidate));
      expect(error.code).toBe("authentication_failed");
      return error.message;
    });
    expect(new Set(messages)).toEqual(new Set(["The bot token is not valid."]));
    expect(storedText()).toBe(before);
  });

  it("refuses the digest of a token as a token", () => {
    const { token } = create();
    expect(
      refusal(() => resolveBotToken(database, digestBotToken(token))).code,
    ).toBe("authentication_failed");
  });
});
