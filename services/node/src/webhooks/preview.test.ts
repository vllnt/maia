import type { DatabaseSync } from "node:sqlite";

import { WEBHOOK_SECRET_ENV_PREFIX } from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../testing/database.js";

import {
  change,
  confirmOf,
  count,
  preview,
  run,
  spec,
} from "./testing/store.js";

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
});

const thrownBy = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    return String(error);
  }
  return "";
};

/**
 * A webhook as a Node before the signing rule left it: the row, journal event
 * and receipt of a confirmed add, holding the canonical spec text that Node
 * wrote for `MAIA_HOOK_SECRET`.
 */
const addStoredBefore = (database: DatabaseSync): string => {
  const { id } = change(database, { kind: "add", spec }).webhook;
  database
    .prepare("UPDATE webhooks SET spec_json = ? WHERE webhook_id = ?")
    .run(
      '{"allowPrivate":false,"events":["session.idle","node.started"],"filters":[],"secretEnv":"MAIA_HOOK_SECRET","url":"https://receiver.example/hook"}',
      id,
    );
  return id;
};

/** What a preview that adds a webhook signing with `variable` throws, as text. */
const refusalOf = (database: DatabaseSync, variable: string): string =>
  thrownBy(() =>
    preview(database, { kind: "add", spec: { ...spec, secretEnv: variable } }),
  );

describe("webhook signing variable (WEBHOOK-SECRETENV)", () => {
  it.each([
    "HOME",
    "PATH",
    "MAIA_HOOK_SECRET",
    WEBHOOK_SECRET_ENV_PREFIX,
    `${WEBHOOK_SECRET_ENV_PREFIX}${"A".repeat(44)}`,
  ])(
    "refuses to add a webhook that signs with %s, and writes nothing",
    (variable) => {
      const named = {
        kind: "add",
        spec: { ...spec, secretEnv: variable },
      } as const;
      expect(thrownBy(() => change(database, named))).not.toBe("");
      expect(thrownBy(() => preview(database, named))).not.toBe("");
      expect(count(database, "webhook_previews")).toBe(0);
      expect(count(database, "webhooks")).toBe(0);
      expect(count(database, "command_receipts")).toBe(0);
    },
  );

  it("refuses a variable the same way whether the Node holds it or not", () => {
    const unset = "MAIA_NEVER_SET_BY_ANYONE";
    const held = refusalOf(database, "PATH");
    expect(process.env.PATH).toBeDefined();
    expect(Object.hasOwn(process.env, unset)).toBe(false);
    expect(held).not.toBe("");
    expect(held).toBe(refusalOf(database, unset));
    expect(held).not.toContain(process.env.PATH);
  });

  it("keeps a webhook stored before the rule listable, testable and removable", () => {
    const oldHookId = addStoredBefore(database);
    const listed = run(database, {
      method: "webhooks.list",
      parameters: { limit: 10 },
    });
    if (listed.method !== "webhooks.list") throw new Error("list");
    expect(listed.items.map((item) => item.spec.secretEnv)).toEqual([
      "MAIA_HOOK_SECRET",
    ]);
    const tested = change(database, {
      expectedRevision: "1",
      kind: "test",
      webhookId: oldHookId,
    });
    expect(tested.deliveryId).toBeDefined();
    const shown = preview(database, {
      expectedRevision: "2",
      kind: "remove",
      webhookId: oldHookId,
    });
    expect(shown.current?.spec.secretEnv).toBe("MAIA_HOOK_SECRET");
    expect(shown.deletesDeliveries).toBe(1);
    expect(confirmOf(database, shown).webhook.state).toBe("removed");
  });
});
