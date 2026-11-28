import { describe, expect, it } from "vitest";

import { hookDataEffectSchema } from "./hook-effect-schema.js";
import {
  HOOK_EVENT_KINDS,
  hookBodySchema,
  MIN_WEBHOOK_SECRET_BYTES,
  storedWebhookSpecSchema,
  WEBHOOK_SECRET_ENV_PREFIX,
  webhookChangeSchema,
  webhookRecordSchema,
  webhooksChangeConfirmParametersSchema,
  webhooksChangePreviewParametersSchema,
  webhooksDeliveriesParametersSchema,
  webhooksListParametersSchema,
  webhooksListResultSchema,
  webhookSpecSchema,
} from "./index.js";

const spec = {
  allowPrivate: false,
  events: ["session.idle", "node.started"],
  filters: [{ key: "label.owner", value: "team-a" }],
  secretEnv: `${WEBHOOK_SECRET_ENV_PREFIX}HOOK`,
  url: "https://receiver.example/hook",
};
const named = (variable: string) => ({ ...spec, secretEnv: variable });
/** A webhook as a Node before the signing rule stored and listed it. */
const recordBefore = {
  actorId: "actor_local_user",
  createdAt: "2026-11-01T09:00:00.000Z",
  droppedParked: 0,
  gapResets: 0,
  id: "hook_1",
  revision: "1",
  schemaVersion: "maia.webhook/v1",
  spec: named("MAIA_HOOK_SECRET"),
  state: "active",
  updatedAt: "2026-11-01T09:00:00.000Z",
};

describe("webhook signing variable (WEBHOOK-SECRETENV)", () => {
  it("names one prefix and one fewest number of secret bytes", () => {
    expect(WEBHOOK_SECRET_ENV_PREFIX).toBe("MAIA_WEBHOOK_SECRET_");
    expect(MIN_WEBHOOK_SECRET_BYTES).toBe(32);
  });

  it("accepts the prefix followed by 1 to 43 characters of A-Z, 0-9 and _", () => {
    ["A", "A".repeat(43), "TEAM_2", "_", "9"].forEach((suffix) => {
      const candidate = named(`${WEBHOOK_SECRET_ENV_PREFIX}${suffix}`);
      expect(webhookSpecSchema.safeParse(candidate).success).toBe(true);
      expect(
        webhookChangeSchema.safeParse({ kind: "add", spec: candidate }).success,
      ).toBe(true);
    });
  });

  it("refuses every other name wherever a new webhook enters", () => {
    [
      "HOME",
      "PATH",
      "HOOK_SECRET",
      "MAIA_HOOK_SECRET",
      "MAIA_SESSION_CREDENTIAL",
      WEBHOOK_SECRET_ENV_PREFIX,
      `${WEBHOOK_SECRET_ENV_PREFIX}${"A".repeat(44)}`,
      `${WEBHOOK_SECRET_ENV_PREFIX}a`,
      `${WEBHOOK_SECRET_ENV_PREFIX}X-Y`,
      `${WEBHOOK_SECRET_ENV_PREFIX}A\n`,
      `X${WEBHOOK_SECRET_ENV_PREFIX}A`,
      WEBHOOK_SECRET_ENV_PREFIX.slice(0, -1),
    ].forEach((name) => {
      const change = { kind: "add", spec: named(name) };
      const confirm = {
        change,
        commandId: "cmd_1",
        inputDigest: `sha256:${"a".repeat(64)}`,
        proof: "p".repeat(43),
      };
      expect([
        name,
        webhookSpecSchema.safeParse(change.spec).success,
        webhookChangeSchema.safeParse(change).success,
        webhooksChangePreviewParametersSchema.safeParse({
          change,
          commandId: "cmd_1",
        }).success,
        webhooksChangeConfirmParametersSchema.safeParse(confirm).success,
      ]).toEqual([name, false, false, false, false]);
    });
  });

  it("still reads a webhook stored under an older name, in a record and a list", () => {
    expect(webhookRecordSchema.safeParse(recordBefore).success).toBe(true);
    expect(
      webhooksListResultSchema.safeParse({
        items: [recordBefore],
        method: "webhooks.list",
      }).success,
    ).toBe(true);
    ["HOME", "MAIA_HOOK_SECRET", spec.secretEnv].forEach((name) => {
      expect(storedWebhookSpecSchema.safeParse(named(name)).success).toBe(true);
    });
    expect(storedWebhookSpecSchema.safeParse(named("lowercase")).success).toBe(
      false,
    );
  });
});

describe("webhook spec", () => {
  it("accepts a bounded HTTPS destination with a named secret variable", () => {
    expect(webhookSpecSchema.safeParse(spec).success).toBe(true);
  });

  it("accepts a subscription to every hook kind", () => {
    expect(
      webhookSpecSchema.safeParse({ ...spec, events: HOOK_EVENT_KINDS })
        .success,
    ).toBe(true);
  });

  it("refuses credentials in the URL, other schemes and a secret value", () => {
    [
      { url: "https://user:pass@receiver.example/" },
      { url: "ftp://receiver.example/" },
      { url: "not a url" },
      { secretEnv: "hunter2-secret-value" },
      { secretEnv: "lowercase" },
    ].forEach((patch) => {
      expect(webhookSpecSchema.safeParse({ ...spec, ...patch }).success).toBe(
        false,
      );
    });
  });

  it("refuses an unknown event, a duplicate event and an unknown filter key", () => {
    [
      { events: ["session.title.changed"] },
      { events: ["session.idle", "session.idle"] },
      { events: [] },
      { filters: [{ key: "title", value: "x" }] },
      {
        filters: [
          { key: "project", value: "a" },
          { key: "project", value: "b" },
        ],
      },
    ].forEach((patch) => {
      expect(webhookSpecSchema.safeParse({ ...spec, ...patch }).success).toBe(
        false,
      );
    });
  });
});

describe("webhook change", () => {
  it("names one exact webhook at its revision, or adds one", () => {
    expect(webhookChangeSchema.safeParse({ kind: "add", spec }).success).toBe(
      true,
    );
    expect(
      webhookChangeSchema.safeParse({
        expectedRevision: "2",
        kind: "remove",
        webhookId: "hook_1",
      }).success,
    ).toBe(true);
    expect(
      webhookChangeSchema.safeParse({ kind: "remove", webhookId: "hook_1" })
        .success,
    ).toBe(false);
  });

  it("has no way to target every webhook", () => {
    expect(
      webhooksChangePreviewParametersSchema.safeParse({
        change: { kind: "remove", webhookId: "all" },
        commandId: "cmd_1",
      }).success,
    ).toBe(false);
  });
});

describe("webhooks operation parameters", () => {
  it("bounds the page size of list and deliveries", () => {
    [webhooksListParametersSchema, webhooksDeliveriesParametersSchema].forEach(
      (schema) => {
        expect(schema.safeParse({ limit: 100 }).success).toBe(true);
        expect(schema.safeParse({ limit: 101 }).success).toBe(false);
        expect(schema.safeParse({ limit: 0 }).success).toBe(false);
      },
    );
    expect(
      webhooksDeliveriesParametersSchema.safeParse({
        failedOnly: true,
        limit: 10,
        webhookId: "hook_1",
      }).success,
    ).toBe(true);
  });

  it("binds a confirm to a command, a digest and a proof", () => {
    const confirm = {
      change: { kind: "add", spec },
      commandId: "cmd_1",
      inputDigest: `sha256:${"a".repeat(64)}`,
      proof: "p".repeat(43),
    };
    expect(
      webhooksChangeConfirmParametersSchema.safeParse(confirm).success,
    ).toBe(true);
    expect(
      webhooksChangeConfirmParametersSchema.safeParse({
        ...confirm,
        inputDigest: "sha256:short",
      }).success,
    ).toBe(false);
    expect(
      webhooksChangeConfirmParametersSchema.safeParse({
        change: confirm.change,
        commandId: "cmd_1",
      }).success,
    ).toBe(false);
  });
});

describe("hook body", () => {
  const body = {
    context: { labels: { owner: "team-a" }, sessionId: "session_1" },
    deliveryId: "delivery_1",
    event: {
      data: { failureClass: "runtime_exit", turnId: "turn_1" },
      id: "evt_1",
      kind: "session.turn.failed",
      ts: "2026-11-03T10:00:00.000Z",
    },
    sample: false,
    schemaVersion: "maia.hook.v1",
  };
  const hook = (kind: string, data: Record<string, string>) => ({
    ...body,
    event: { ...body.event, data, kind },
  });

  it("accepts the metadata-only projection", () => {
    expect(hookBodySchema.safeParse(body).success).toBe(true);
  });

  it("refuses a field that could carry text a person wrote", () => {
    expect(
      hookBodySchema.safeParse({
        ...body,
        event: { ...body.event, data: { ...body.event.data, message: "boom" } },
      }).success,
    ).toBe(false);
    expect(
      hookBodySchema.safeParse({
        ...body,
        context: { ...body.context, title: "first prompt line" },
      }).success,
    ).toBe(false);
    expect(
      hookBodySchema.safeParse({
        ...body,
        event: { ...body.event, data: { failureClass: "Boom: it broke" } },
      }).success,
    ).toBe(false);
  });

  it("refuses a sample that is not the test event, and the reverse", () => {
    expect(hookBodySchema.safeParse({ ...body, sample: true }).success).toBe(
      false,
    );
    expect(
      hookBodySchema.safeParse({
        ...body,
        event: { ...body.event, kind: "webhook.test" },
      }).success,
    ).toBe(false);
    expect(
      hookBodySchema.safeParse({
        ...body,
        event: { ...body.event, kind: "webhook.test" },
        sample: true,
      }).success,
    ).toBe(true);
  });

  it("refuses a lone surrogate in a label", () => {
    expect(
      hookBodySchema.safeParse({
        ...body,
        context: { ...body.context, labels: { owner: "team\uD800" } },
      }).success,
    ).toBe(false);
  });

  it("carries an approval, an inbox item and a Node health change as IDs and kinds", () => {
    [
      hook("approval.requested", {
        approvalId: "approval_1",
        approvalKind: "command",
      }),
      hook("approval.resolved", {
        approvalId: "approval_1",
        approvalKind: "question",
        to: "answered",
      }),
      hook("inbox.item.created", {
        itemId: "interaction_1",
        itemKind: "question",
      }),
      hook("inbox.item.settled", {
        itemId: "interaction_1",
        itemKind: "question",
        to: "cancelled",
      }),
      hook("node.health.changed", { scope: "memory", to: "warn" }),
    ].forEach((candidate) => {
      expect(hookBodySchema.safeParse(candidate).success).toBe(true);
    });
  });

  it("refuses an approval hook that carries the approval text or lacks its ID or kind", () => {
    const approval = {
      ...body,
      event: {
        ...body.event,
        data: { approvalId: "approval_1", approvalKind: "command" },
        kind: "approval.requested",
      },
    };
    expect(hookBodySchema.safeParse(approval).success).toBe(true);
    [
      {
        approvalId: "approval_1",
        approvalKind: "command",
        summary: "Delete the build directory",
      },
      { approvalId: "approval_1", approvalKind: "Delete the build directory" },
      { approvalId: "approval_1" },
      { approvalKind: "command" },
    ].forEach((data) => {
      expect(
        hookBodySchema.safeParse({
          ...approval,
          event: { ...approval.event, data },
        }).success,
      ).toBe(false);
    });
  });

  /** A goal-drift hook as the Node builds it: the Session and the Project in the context, and no label. */
  const drift = (kind: string, data: Record<string, string>) => ({
    ...hook(kind, data),
    context: { projectId: "project_1", sessionId: "session_1" },
  });

  it("carries a goal drift as its state and rule, and refuses one that lacks either or carries text", () => {
    ["drift.raised", "drift.settled"].forEach((kind) => {
      expect(
        hookBodySchema.safeParse(
          drift(kind, { driftKind: "drift", driftRule: "D1" }),
        ).success,
      ).toBe(true);
      const refused: readonly Record<string, string>[] = [
        { driftKind: "stall" },
        { driftRule: "S1" },
        { driftKind: "off goal", driftRule: "S1" },
        { driftKind: "stall", driftRule: "S1", summary: "the goal text" },
      ];
      refused.forEach((data) => {
        expect(hookBodySchema.safeParse(drift(kind, data)).success).toBe(false);
      });
    });
  });

  it("closes a goal drift: no label, and no data field but its state and rule", () => {
    const data = { driftKind: "stall", driftRule: "S1" };
    ["drift.raised", "drift.settled"].forEach((kind) => {
      // A label is text a person set: every other kind may carry it, a goal drift never.
      expect(hookBodySchema.safeParse(hook(kind, data)).success).toBe(false);
      // Each other field the data schema holds is valid on its own kind and refused here.
      Object.entries({
        approvalId: "approval_1",
        failureClass: "runtime_exit",
        itemId: "inbox_1",
        reasonClass: "memory",
        scope: "memory",
        to: "a state a person named",
        turnId: "turn_1",
      }).forEach(([field, value]) => {
        expect(
          hookBodySchema.safeParse(drift(kind, { ...data, [field]: value }))
            .success,
        ).toBe(false);
      });
    });
  });

  it("holds exactly these data fields, each an ID, a class code or a bounded state name", () => {
    expect(Object.keys(hookDataEffectSchema.fields).toSorted()).toEqual([
      "adoptedFrom",
      "approvalId",
      "approvalKind",
      "driftKind",
      "driftRule",
      "droppedSinceLast",
      "failureClass",
      "itemId",
      "itemKind",
      "previousShutdown",
      "reason",
      "reasonClass",
      "resumed",
      "scope",
      "to",
      "turnId",
      "updateId",
    ]);
  });

  it("lists the vocabulary with no hook.* kind", () => {
    expect(HOOK_EVENT_KINDS).toContain("webhook.test");
    expect(HOOK_EVENT_KINDS.some((kind) => kind.startsWith("hook."))).toBe(
      false,
    );
  });
});
