import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../../local-node/index.js";
import { sessionListParametersSchema, sessionSchema } from "../index.js";

import {
  sessionReadMarkParametersSchema,
  sessionReadMarkResultSchema,
  sessionSnoozeClearParametersSchema,
  sessionSnoozeClearResultSchema,
  sessionSnoozeSetParametersSchema,
  sessionSnoozeSetResultSchema,
} from "./contract.js";

const at = "2026-12-08T09:00:00.000Z";
const until = "2026-12-08T10:00:00.000Z";
const marked = { commandId: "command_read", sessionId: "session_01" } as const;

const receiptOf = (method: string, target = "session_01") => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_read",
  createdAt: at,
  eventCursor: "9",
  method,
  receiptId: "receipt_triage",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: "session" },
  updatedAt: at,
});

const resultOf = (method: string, triage: object, target?: string) => ({
  delivery: "new",
  method,
  receipt: receiptOf(method, target),
  triage: { sessionId: "session_01", ...triage },
});

const refuses = (
  schema: { readonly safeParse: (value: unknown) => { success: boolean } },
  values: readonly unknown[],
) => {
  values
    .map((value) => schema.safeParse(value).success)
    .forEach((accepted) => {
      expect(accepted).toBe(false);
    });
};

const TRIAGE_METHODS = [
  "session.read.mark",
  "session.snooze.clear",
  "session.snooze.set",
] as const;

describe("session triage contract", () => {
  it("names one Session under a command ID, and a snooze its exact time", () => {
    expect(sessionReadMarkParametersSchema.parse(marked)).toEqual(marked);
    expect(sessionSnoozeClearParametersSchema.parse(marked)).toEqual(marked);
    const snooze = { ...marked, until };
    expect(sessionSnoozeSetParametersSchema.parse(snooze)).toEqual(snooze);
    refuses(sessionReadMarkParametersSchema, [
      {},
      { ...marked, commandId: "" },
      { ...marked, expectedRevision: "3" },
    ]);
    refuses(sessionSnoozeSetParametersSchema, [
      marked,
      { ...marked, until: "in an hour" },
      { ...marked, until: "2026-12-08" },
    ]);
  });

  it("returns the person's triage of the Session under the operation's own receipt", () => {
    const read = resultOf("session.read.mark", { unread: false });
    expect(sessionReadMarkResultSchema.parse(read)).toEqual(read);
    const snoozed = resultOf("session.snooze.set", {
      snoozedUntil: until,
      unread: true,
    });
    expect(sessionSnoozeSetResultSchema.parse(snoozed)).toEqual(snoozed);
    const cleared = resultOf("session.snooze.clear", { unread: false });
    expect(sessionSnoozeClearResultSchema.parse(cleared)).toEqual(cleared);
    refuses(sessionReadMarkResultSchema, [
      resultOf("session.read.mark", { unread: true }),
      resultOf("session.read.mark", { unread: false }, "session_02"),
      { ...read, receipt: receiptOf("session.pin") },
    ]);
    refuses(sessionSnoozeSetResultSchema, [
      resultOf("session.snooze.set", { unread: false }),
    ]);
    refuses(sessionSnoozeClearResultSchema, [
      resultOf("session.snooze.clear", { snoozedUntil: until, unread: false }),
    ]);
    expect(localNodeSuccessResultSchema.safeParse(snoozed).success).toBe(true);
  });

  it("are reversible Node requests a person alone sends, with receipts and no confirmation", () => {
    TRIAGE_METHODS.forEach((method) => {
      const parameters =
        method === "session.snooze.set" ? { ...marked, until } : marked;
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }).method,
      ).toBe(method);
      const operation = MAIA_FEATURE_OPERATIONS.find(
        (candidate) => candidate.method === method,
      );
      expect(operation?.policy).toMatchObject({
        confirmation: "none",
        receipt: "required",
        revisionGuard: false,
        risk: "reversible",
      });
      expect(operation?.projections).toMatchObject({
        agent: { access: "human-only" },
        cli: true,
        coordinator: false,
        paired: true,
      });
    });
  });

  it("adds a person's unread and snooze to a Session, and a snoozed filter to the list", () => {
    const session = {
      createdAt: at,
      id: "session_01",
      projectId: "project_01",
      revision: "5",
      schemaVersion: 4,
      snoozedUntil: until,
      state: "stopped",
      unread: true,
      updatedAt: at,
      workspaceId: "workspace_01",
      workspaceRevision: "2",
    } as const;
    expect(sessionSchema.parse(session)).toEqual(session);
    refuses(sessionSchema, [
      { ...session, unread: "yes" },
      { ...session, snoozedUntil: "later" },
    ]);
    expect(sessionListParametersSchema.parse({ snoozed: "only" })).toEqual({
      snoozed: "only",
    });
    expect(sessionListParametersSchema.parse({ snoozed: "exclude" })).toEqual({
      snoozed: "exclude",
    });
    refuses(sessionListParametersSchema, [
      { snoozed: true },
      { snoozed: "all" },
    ]);
  });
});
