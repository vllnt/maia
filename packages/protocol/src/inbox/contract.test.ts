import { describe, expect, it } from "vitest";

import {
  COORDINATOR_TOOL_OPERATIONS,
  showSessionTools,
} from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";

import {
  inboxConfirmationSchema as confirmationSchema,
  inboxItemSchema as itemSchema,
  inboxListParametersSchema as list,
  inboxListResultSchema as listResult,
  inboxMustReadPostedSchema as mustReadPosted,
  inboxPostParametersSchema as post,
  inboxPostResultSchema as postResult,
  inboxRespondParametersSchema as respond,
  inboxRespondResultSchema as respondResult,
  inboxSettleParametersSchema as settle,
  inboxSettleResultSchema as settleResult,
  inboxShowResultSchema as showResult,
  inboxSnoozeParametersSchema as snooze,
} from "./contract.js";
import {
  inboxItemEffectSchema,
  MAX_INBOX_MARKDOWN_BYTES,
} from "./effect-schema.js";
import { INBOX_FEATURE } from "./feature.js";

const at = "2026-10-03T12:00:00.000Z";
const itemId = `inbox_${"a".repeat(32)}`;
const digest = `sha256:${"a".repeat(64)}`;
const item = {
  approvalId: "approval_01",
  createdAt: at,
  itemId,
  kind: "approval",
  principalId: "actor_local_user",
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: "session_01",
  state: "open",
  turnId: "turn_01",
  updatedAt: at,
} as const;
const settled = {
  ...item,
  revision: "2",
  state: "settled",
  updatedAt: "2026-10-03T12:01:00.000Z",
} as const;
const approval = {
  approvalId: "approval_01",
  createdAt: at,
  executor: "codex-cli",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: true,
  kind: "command",
  requestDigest: digest,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_01",
  status: "pending",
  summary: "touch /tmp/outside",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;
const approved = {
  ...approval,
  resolution: {
    actorId: "actor_local_user",
    resolvedAt: "2026-10-03T12:01:00.000Z",
  },
  revision: "2",
  status: "approved",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId: "command_01",
  createdAt: "2026-10-03T12:01:00.000Z",
  eventCursor: "9",
  method: "inbox.respond",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "approval_01", type: "approval" },
  updatedAt: "2026-10-03T12:01:00.000Z",
} as const;

describe("inbox items", () => {
  it("accepts each kind with the ids it names", () => {
    const finished = {
      ...item,
      approvalId: undefined,
      kind: "finished_session",
      turnId: undefined,
    };
    [
      item,
      { ...item, kind: "question" },
      { ...finished },
      { ...finished, kind: "failed_turn", turnId: "turn_01" },
      { ...finished, kind: "goal_drift" },
      { ...finished, kind: "confirmation", sessionId: undefined },
      { ...item, snoozedUntil: "2026-10-03T13:00:00.000Z", state: "snoozed" },
    ].forEach((value) => {
      expect(itemSchema.safeParse(value).success).toBe(true);
    });
  });

  it("holds exactly these fields: ids, kinds, a state, times, a secret's name, a must-read title and a proposing bot's name, never a text", () => {
    expect(Object.keys(inboxItemEffectSchema.fields).toSorted()).toEqual([
      "approvalId",
      "botName",
      "createdAt",
      "itemId",
      "kind",
      "principalId",
      "revision",
      "schemaVersion",
      "secretName",
      "sessionId",
      "snoozedUntil",
      "state",
      "title",
      "turnId",
      "updatedAt",
    ]);
    // A goal-drift item names its Session and nothing else a person or an agent wrote.
    const drift = {
      ...item,
      approvalId: undefined,
      kind: "goal_drift",
      turnId: undefined,
    };
    expect(itemSchema.safeParse(drift).success).toBe(true);
    ["note", "summary", "text", "title"].forEach((field) => {
      expect(
        itemSchema.safeParse({ ...drift, [field]: "Ship the slice." }).success,
      ).toBe(false);
    });
  });

  it("refuses an inconsistent item", () => {
    [
      { ...item, approvalId: undefined },
      { ...item, turnId: undefined },
      { ...item, kind: "failed_turn" },
      { ...item, kind: "finished_session", sessionId: undefined },
      {
        ...item,
        approvalId: undefined,
        kind: "goal_drift",
        sessionId: undefined,
        turnId: undefined,
      },
      { ...item, kind: "goal_drift" },
      { ...item, snoozedUntil: at },
      { ...item, state: "snoozed" },
      { ...item, updatedAt: "2026-10-03T11:00:00.000Z" },
      { ...item, itemId: "inbox_01" },
      { ...item, text: "touch /tmp/outside" },
    ].forEach((value) => {
      expect(itemSchema.safeParse(value).success).toBe(false);
    });
  });
});

describe("inbox operations", () => {
  it("bounds the list and names a state", () => {
    expect(list.safeParse({ limit: 50 }).success).toBe(true);
    expect(list.safeParse({ limit: 1, state: "snoozed" }).success).toBe(true);
    expect(list.safeParse({ limit: 51 }).success).toBe(false);
    expect(list.safeParse({ limit: 5, state: "all" }).success).toBe(false);
  });

  it("binds an answer to the digest read and to its own fields", () => {
    const base = { commandId: "command_01", itemId, requestDigest: digest };
    [
      { ...base, decision: "approve" },
      { ...base, decision: "deny", reason: "Not now." },
      { ...base, answer: "SQLite", decision: "answer" },
    ].forEach((value) => {
      expect(respond.safeParse(value).success).toBe(true);
    });
    [
      { ...base, decision: "answer" },
      { ...base, answer: "yes", decision: "approve" },
      { ...base, decision: "approve", reason: "fine" },
      { commandId: "command_01", decision: "approve", itemId },
      { ...base, approvalId: "approval_01", decision: "approve" },
      { ...base, decision: "approve", itemId: "approval_01" },
    ].forEach((value) => {
      expect(respond.safeParse(value).success).toBe(false);
    });
  });

  it("settles and snoozes an exact item at an exact revision", () => {
    const base = { commandId: "command_01", expectedRevision: "1", itemId };
    expect(settle.safeParse(base).success).toBe(true);
    expect(snooze.safeParse({ ...base, until: at }).success).toBe(true);
    [
      { commandId: "command_01", itemId },
      { ...base, itemId: "all" },
      { ...base, until: at },
    ].forEach((value) => {
      expect(settle.safeParse(value).success).toBe(false);
    });
    expect(snooze.safeParse(base).success).toBe(false);
  });

  it("checks results against the item and its receipt", () => {
    expect(
      listResult.safeParse({ items: [item], method: "inbox.list" }).success,
    ).toBe(true);
    expect(
      listResult.safeParse({ items: [item, item], method: "inbox.list" })
        .success,
    ).toBe(false);
    expect(
      showResult.safeParse({ approval, item, method: "inbox.show" }).success,
    ).toBe(true);
    [
      { item, method: "inbox.show" },
      { approval: { ...approval, approvalId: "approval_02" }, item },
      {
        approval,
        item: { ...item, approvalId: undefined, kind: "failed_turn" },
      },
    ].forEach((value) => {
      expect(
        showResult.safeParse({ method: "inbox.show", ...value }).success,
      ).toBe(false);
    });

    const answered = {
      approval: approved,
      commandId: "command_01",
      delivery: "new",
      item: settled,
      method: "inbox.respond",
      receipt,
    } as const;
    expect(respondResult.parse(answered)).toEqual(answered);
    [
      { ...answered, approval },
      { ...answered, item },
      { ...answered, receipt: { ...receipt, actorId: "actor_other" } },
      { ...answered, receipt: { ...receipt, method: "approval.respond" } },
      {
        ...answered,
        receipt: { ...receipt, target: { id: itemId, type: "inbox_item" } },
      },
    ].forEach((value) => {
      expect(respondResult.safeParse(value).success).toBe(false);
    });

    const settledResult = {
      commandId: "command_02",
      delivery: "new",
      item: settled,
      method: "inbox.settle",
      receipt: {
        ...receipt,
        commandId: "command_02",
        method: "inbox.settle",
        target: { id: itemId, type: "inbox_item" },
      },
    } as const;
    expect(settleResult.parse(settledResult)).toEqual(settledResult);
    expect(
      settleResult.safeParse({
        ...settledResult,
        receipt: {
          ...settledResult.receipt,
          target: { id: itemId, type: "approval" },
        },
      }).success,
    ).toBe(false);
  });

  it("lets a paired client read, answer, settle and snooze the person's items", () => {
    // A paired client acts for the person who paired it (WEB-R1a, #538): it
    // reads that person's items, marks one done or snoozes it, and answers a
    // bot's proposal through the same trusted confirmation as approval.respond.
    expect(
      INBOX_FEATURE.operations.map(({ method, projections }) => [
        method,
        projections.paired,
      ]),
    ).toEqual([
      ["inbox.list", true],
      ["inbox.post", false],
      ["inbox.show", true],
      ["inbox.respond", true],
      ["inbox.settle", true],
      ["inbox.snooze", true],
    ]);
  });

  it("keeps the answer human-only, with receipts for the three changes", () => {
    expect(agentExposureOf("inbox.respond").access).toBe("human-only");
    expect(agentExposureOf("inbox.settle").access).toBe("human-only");
    expect(agentExposureOf("inbox.snooze").access).toBe("human-only");
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining(["inbox.respond", "inbox.settle", "inbox.snooze"]),
    );
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining(["inbox.list", "inbox.show"]),
    );
    expect(
      COORDINATOR_TOOL_OPERATIONS.filter((method) =>
        method.startsWith("inbox."),
      ),
    ).toEqual([]);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "inbox.show",
        parameters: { itemId },
      }).success,
    ).toBe(true);
  });
});

describe("bot proposals (B4)", () => {
  const confirmationItem = {
    createdAt: at,
    itemId,
    kind: "confirmation",
    principalId: "actor_local_user",
    revision: "1",
    schemaVersion: "maia.inbox/v1",
    sessionId: "session_01",
    state: "open",
    updatedAt: at,
  } as const;
  const proposal = {
    createdAt: at,
    expiresAt: "2026-10-04T12:00:00.000Z",
    input: {
      commandId: "command_x",
      expectedRevision: "3",
      sessionId: "session_01",
    },
    inputDigest: "b".repeat(64),
    itemId,
    operation: "session.archive",
    principalId: "principal_bot",
    requestDigest: digest,
    revision: "3",
    status: "pending",
    targets: [{ id: "session_01", type: "session" }],
  } as const;
  const confirmed = {
    ...proposal,
    resolution: {
      actorId: "actor_local_user",
      executedReceiptId: "receipt_09",
      resolvedAt: "2026-10-03T12:01:00.000Z",
    },
    status: "confirmed",
  } as const;
  const decisionReceipt = {
    ...receipt,
    proposedBy: "principal_bot",
    target: { id: itemId, type: "inbox_item" },
  } as const;
  const executed = {
    ...receipt,
    commandId: "command_x",
    method: "session.archive",
    proposedBy: "principal_bot",
    receiptId: "receipt_09",
    target: { id: "session_01", type: "session" },
  } as const;

  it("is decided by a person, never by the bot that proposed it", () => {
    expect(confirmationSchema.parse(proposal)).toEqual(proposal);
    expect(confirmationSchema.parse(confirmed)).toEqual(confirmed);
    [
      { ...proposal, status: "confirmed" },
      { ...proposal, resolution: confirmed.resolution },
      {
        ...confirmed,
        resolution: { ...confirmed.resolution, actorId: "principal_bot" },
      },
      { ...confirmed, status: "denied" },
      { ...proposal, expiresAt: at },
      { ...proposal, requestDigest: "b".repeat(64) },
    ].forEach((value) => {
      expect(confirmationSchema.safeParse(value).success).toBe(false);
    });
  });

  it("keeps a person's reason for a denial, and only for a denial", () => {
    const denied = {
      ...proposal,
      resolution: {
        actorId: "actor_local_user",
        reason: "Not now: the docs stay.",
        resolvedAt: "2026-10-03T12:01:00.000Z",
      },
      status: "denied",
    } as const;
    expect(confirmationSchema.parse(denied)).toEqual(denied);
    [
      {
        ...confirmed,
        resolution: { ...confirmed.resolution, reason: "Ran it." },
      },
      { ...denied, resolution: { ...denied.resolution, reason: "" } },
      {
        ...denied,
        resolution: { ...denied.resolution, reason: "x".repeat(1025) },
      },
    ].forEach((value) => {
      expect(confirmationSchema.safeParse(value).success).toBe(false);
    });
  });

  it("shows the proposal a confirmation item holds, and only that item's", () => {
    expect(
      showResult.safeParse({
        confirmation: proposal,
        item: confirmationItem,
        method: "inbox.show",
      }).success,
    ).toBe(true);
    [
      { item: confirmationItem },
      { confirmation: proposal, item },
      {
        confirmation: { ...proposal, itemId: `inbox_${"f".repeat(32)}` },
        item: confirmationItem,
      },
    ].forEach((value) => {
      expect(
        showResult.safeParse({ method: "inbox.show", ...value }).success,
      ).toBe(false);
    });
  });

  it("answers a decision with a receipt that names the person and the bot", () => {
    const decided = {
      commandId: "command_01",
      confirmation: confirmed,
      delivery: "new",
      executed,
      item: { ...confirmationItem, revision: "2", state: "settled" },
      method: "inbox.respond",
      receipt: decisionReceipt,
    } as const;
    expect(respondResult.parse(decided)).toEqual(decided);
    [
      { ...decided, receipt: { ...decisionReceipt, actorId: "principal_bot" } },
      { ...decided, executed: { ...executed, receiptId: "receipt_10" } },
      { ...decided, item: confirmationItem },
      {
        ...decided,
        receipt: {
          ...decisionReceipt,
          target: { id: "approval_01", type: "approval" },
        },
      },
    ].forEach((value) => {
      expect(respondResult.safeParse(value).success).toBe(false);
    });
  });
});

describe("must-read items (MUSTREAD-1)", () => {
  const mustRead = {
    createdAt: at,
    itemId,
    kind: "must_read",
    principalId: "actor_local_user",
    revision: "1",
    schemaVersion: "maia.inbox/v1",
    sessionId: "session_01",
    state: "open",
    title: "Draft: release notes",
    updatedAt: at,
  } as const;
  const posted = {
    commandId: "command_03",
    delivery: "new",
    item: mustRead,
    method: "inbox.post",
    receipt: {
      ...receipt,
      aggregateRevision: "1",
      commandId: "command_03",
      method: "inbox.post",
      target: { id: itemId, type: "inbox_item" },
    },
  } as const;

  it("names its Session and carries a one-line title; no other kind has one", () => {
    expect(itemSchema.safeParse(mustRead).success).toBe(true);
    [
      { ...mustRead, title: undefined },
      { ...mustRead, sessionId: undefined },
      { ...mustRead, title: " " },
      { ...mustRead, title: "two\nlines" },
      { ...mustRead, title: "bell\u0007" },
      { ...mustRead, title: "Notes\u202Edaer kraM" },
      { ...mustRead, title: "Notes\u2067isolated" },
      { ...mustRead, title: "x".repeat(121) },
      { ...item, title: "Not a must-read item." },
    ].forEach((value) => {
      expect(itemSchema.safeParse(value).success).toBe(false);
    });
  });

  it("checks a long run of tabs in linear time, then refuses a control character after it", () => {
    const tabs = "\t".repeat(60_000);
    const parameters = { commandId: "command_04", title: "Tabs" };
    const started = performance.now();
    expect(
      post.safeParse({ ...parameters, markdown: `${tabs}x` }).success,
    ).toBe(true);
    // The worst case for a backtracking pattern: the refusal comes at the end.
    expect(
      post.safeParse({ ...parameters, markdown: `x${tabs}\u0007` }).success,
    ).toBe(false);
    expect(
      post.safeParse({ ...parameters, markdown: `x${"\t\n".repeat(30_000)}\r` })
        .success,
    ).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("takes Markdown with line breaks and tabs, and refuses an escape, an empty text or one past the cap", () => {
    const parameters = {
      commandId: "command_03",
      markdown: "# Release notes\n\n- one\n\t- two",
      title: "Draft: release notes",
    };
    expect(post.safeParse(parameters).success).toBe(true);
    expect(
      post.safeParse({
        ...parameters,
        markdown: "é".repeat(MAX_INBOX_MARKDOWN_BYTES / 2),
      }).success,
    ).toBe(true);
    [
      "",
      " \n",
      "\u001B[31mred\u001B[0m",
      "carriage\rreturn",
      "nul\u0000",
      "reversed\u202Etxt.exe",
      "é".repeat(MAX_INBOX_MARKDOWN_BYTES / 2 + 1),
    ].forEach((markdown) => {
      expect(post.safeParse({ ...parameters, markdown }).success).toBe(false);
    });
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "inbox.post",
        parameters,
      }).success,
    ).toBe(true);
  });

  it("shows the text of a must-read item, and of no other kind", () => {
    const shown = {
      item: mustRead,
      markdown: "# Release notes",
      method: "inbox.show",
    };
    expect(showResult.safeParse(shown).success).toBe(true);
    expect(
      showResult.safeParse({ ...shown, markdown: undefined }).success,
    ).toBe(false);
    expect(
      showResult.safeParse({
        approval,
        item,
        markdown: "# Notes",
        method: "inbox.show",
      }).success,
    ).toBe(false);
  });

  it("returns the posted item bound to its receipt", () => {
    expect(postResult.parse(posted)).toEqual(posted);
    expect(localNodeSuccessResultSchema.safeParse(posted).success).toBe(true);
    [
      {
        ...posted,
        item: {
          ...item,
          approvalId: undefined,
          kind: "goal_drift",
          turnId: undefined,
        },
      },
      { ...posted, receipt: { ...posted.receipt, method: "inbox.settle" } },
      {
        ...posted,
        receipt: {
          ...posted.receipt,
          target: { id: itemId, type: "approval" },
        },
      },
    ].forEach((value) => {
      expect(postResult.safeParse(value).success).toBe(false);
    });
  });

  it("is posted by a Session alone, loaded for every Session, and its event carries no text", () => {
    const descriptor = INBOX_FEATURE.operations.find(
      ({ method }) => method === "inbox.post",
    );
    expect(descriptor?.projections).toMatchObject({
      cli: false,
      coordinator: false,
      desktop: false,
      paired: false,
      session: { group: "inbox" },
    });
    expect(agentExposureOf("inbox.post").access).toBe("unsupported");
    expect(
      showSessionTools({
        canCreateChild: false,
        children: 0,
        liveChildren: 0,
        manager: false,
        project: false,
        relists: true,
        role: "worker",
      }).loaded,
    ).toContain("inbox");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("inbox.post");
    expect(
      mustReadPosted.safeParse({ itemId, sessionId: "session_01" }).success,
    ).toBe(true);
    expect(
      mustReadPosted.safeParse({
        itemId,
        sessionId: "session_01",
        title: "Draft: release notes",
      }).success,
    ).toBe(false);
  });

  it("reaches the Desktop renderer for the reads and changes a paired browser makes", () => {
    expect(
      INBOX_FEATURE.operations.map(({ method, projections }) => [
        method,
        projections.desktop,
      ]),
    ).toEqual([
      ["inbox.list", "reviewed-renderer-local-node"],
      ["inbox.post", false],
      ["inbox.show", "reviewed-renderer-local-node"],
      ["inbox.respond", "reviewed-renderer-local-node"],
      ["inbox.settle", "reviewed-renderer-local-node"],
      ["inbox.snooze", "reviewed-renderer-local-node"],
    ]);
  });
});
