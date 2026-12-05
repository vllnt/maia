import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";
import { sessionStreamRecordSchema } from "../session-stream/index.js";

import {
  answerTextOf,
  approvalListParametersSchema as list,
  approvalListResultSchema as listResult,
  approvalRespondParametersSchema as respond,
  approvalRespondResultSchema as respondResult,
  approvalSchema,
} from "./contract.js";

const digest = `sha256:${"a".repeat(64)}`;
const pending = {
  approvalId: "approval_01",
  createdAt: "2026-10-03T12:00:00.000Z",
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
  ...pending,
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
  method: "approval.respond",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "approval_01", type: "approval" },
  updatedAt: "2026-10-03T12:01:00.000Z",
} as const;

describe("approval records", () => {
  it("accepts a pending request and each resolution", () => {
    expect(approvalSchema.parse(pending)).toEqual(pending);
    expect(approvalSchema.parse(approved)).toEqual(approved);
    const question = {
      ...pending,
      forSessionOffered: false,
      kind: "question",
      options: [
        { label: "Postgres", optionId: "option_1" },
        { label: "SQLite", optionId: "option_2" },
      ],
      resolution: { ...approved.resolution, answer: "SQLite" },
      revision: "2",
      status: "answered",
      summary: "Which database?",
    } as const;
    expect(approvalSchema.parse(question)).toEqual(question);
    const expired = {
      ...pending,
      resolution: {
        actorId: "node",
        reason: "No person answered in time.",
        resolvedAt: pending.expiresAt,
      },
      revision: "2",
      status: "expired",
    } as const;
    expect(approvalSchema.parse(expired)).toEqual(expired);
  });

  it("refuses an inconsistent lifecycle", () => {
    [
      { ...pending, revision: "2" },
      { ...approved, resolution: undefined },
      { ...approved, kind: "question" },
      { ...pending, kind: "command", options: [] },
      { ...approved, resolution: { ...approved.resolution, answer: "yes" } },
      {
        ...approved,
        forSessionOffered: false,
        resolution: { ...approved.resolution, forSession: true },
      },
      {
        ...approved,
        resolution: { ...approved.resolution, forSession: true },
        status: "denied",
      },
      { ...pending, expiresAt: pending.createdAt },
      { ...pending, summary: "run \u001B[2Jclear" },
      { ...pending, summary: "rm -rf \u202Etxt.exe" },
      { ...pending, summary: "curl a\u200Bb" },
      { ...pending, summary: "one\u2028two" },
    ].forEach((value) => {
      expect(approvalSchema.safeParse(value).success).toBe(false);
    });
  });
});

describe("a request that asks several questions", () => {
  const asked = {
    ...pending,
    forSessionOffered: false,
    kind: "question",
    questions: [
      {
        header: "Database",
        options: [
          { description: "A server.", label: "Postgres", optionId: "option_1" },
          { description: "A file.", label: "SQLite", optionId: "option_2" },
        ],
        question: "Which database?",
      },
      {
        multiSelect: true,
        options: [
          { label: "Lint", optionId: "option_1" },
          { label: "Tests", optionId: "option_2" },
        ],
        question: "Which checks run?",
      },
    ],
    summary: "Database\nWhich database?\n\nWhich checks run?",
  } as const;
  const answered = {
    ...asked,
    resolution: {
      ...approved.resolution,
      answer: "Which database? SQLite\nWhich checks run? Lint, Tests",
      answers: [["SQLite"], ["Lint", "Tests"]],
    },
    revision: "2",
    status: "answered",
  } as const;

  it("keeps each question, its options' descriptions and each answer", () => {
    expect(approvalSchema.parse(asked)).toEqual(asked);
    expect(approvalSchema.parse(answered)).toEqual(answered);
  });

  it("refuses questions on another kind, more than four, and answers that do not match them one for one", () => {
    [
      { ...asked, kind: "command" },
      {
        ...asked,
        questions: Array.from({ length: 5 }, () => asked.questions[0]),
      },
      {
        ...answered,
        resolution: { ...answered.resolution, answers: [["SQLite"]] },
      },
    ].forEach((record) => {
      expect(() => approvalSchema.parse(record)).toThrow();
    });
  });

  it("marks one recommended option, and only as the first", () => {
    const [first, second] = asked.questions[0].options;
    const recommending = (options: readonly object[]) => ({
      ...asked,
      questions: [{ ...asked.questions[0], options }, asked.questions[1]],
    });
    const marked = recommending([{ ...first, recommended: true }, second]);
    expect(approvalSchema.parse(marked)).toEqual(marked);
    [
      recommending([first, { ...second, recommended: true }]),
      recommending([
        { ...first, recommended: true },
        { ...second, recommended: true },
      ]),
    ].forEach((record) => {
      expect(approvalSchema.safeParse(record).success).toBe(false);
    });
  });

  it("lets a question and its header use the summary's budget, as a single question always could", () => {
    const long = {
      ...asked,
      questions: [{ header: "h".repeat(1100), question: "q".repeat(1100) }],
      summary: `${"h".repeat(1100)}\n${"q".repeat(1100)}`,
    };
    expect(approvalSchema.parse(long)).toEqual(long);
    expect(() =>
      approvalSchema.parse({
        ...long,
        questions: [{ question: "q".repeat(8193) }],
      }),
    ).toThrow();
  });

  it("takes answers with an answer alone", () => {
    const base = {
      answer: "SQLite",
      approvalId: "approval_01",
      commandId: "command_01",
      requestDigest: pending.requestDigest,
    };
    expect(
      respond.parse({ ...base, answers: [["SQLite"]], decision: "answer" }),
    ).toMatchObject({ answers: [["SQLite"]] });
    expect(() =>
      respond.parse({
        ...base,
        answer: undefined,
        answers: [["SQLite"]],
        decision: "deny",
      }),
    ).toThrow();
  });

  it("reads several answers as one text that fits the answer budget", () => {
    const questions = [
      { question: "Which store?" },
      { multiSelect: true as const, question: "Which checks run?" },
    ];
    expect(answerTextOf(questions, [["SQLite"], ["Lint", "Tests"]])).toBe(
      "Which store?\nSQLite\n\nWhich checks run?\nLint, Tests",
    );
    const long = answerTextOf(
      [{ question: "Q?" }],
      [Array.from({ length: 8 }, () => "é".repeat(600))],
    );
    expect(new TextEncoder().encode(long).byteLength).toBeLessThanOrEqual(4096);
    expect(
      respond.parse({
        answer: long,
        approvalId: "approval_01",
        commandId: "command_01",
        decision: "answer",
        requestDigest: pending.requestDigest,
      }),
    ).toMatchObject({ answer: long });
  });
});

describe("approval operations", () => {
  it("binds a decision to the request digest and its own fields", () => {
    const base = {
      approvalId: "approval_01",
      commandId: "command_01",
      requestDigest: digest,
    };
    expect(respond.safeParse({ ...base, decision: "approve" }).success).toBe(
      true,
    );
    expect(
      respond.safeParse({ ...base, decision: "deny", reason: "Not now." })
        .success,
    ).toBe(true);
    expect(
      respond.safeParse({ ...base, answer: "SQLite", decision: "answer" })
        .success,
    ).toBe(true);
    [
      { ...base, decision: "answer" },
      { ...base, answer: "yes", decision: "approve" },
      { ...base, decision: "approve", reason: "fine" },
      { approvalId: "approval_01", commandId: "c", decision: "approve" },
      { ...base, actorId: "actor_x", decision: "approve" },
    ].forEach((value) => {
      expect(respond.safeParse(value).success).toBe(false);
    });
    expect(list.safeParse({ limit: 50 }).success).toBe(true);
    expect(list.safeParse({ limit: 51 }).success).toBe(false);
  });

  it("checks results against their receipt", () => {
    const result = {
      approval: approved,
      commandId: "command_01",
      delivery: "new",
      method: "approval.respond",
      receipt,
    } as const;
    expect(respondResult.parse(result)).toEqual(result);
    expect(
      respondResult.safeParse({ ...result, approval: pending }).success,
    ).toBe(false);
    expect(
      respondResult.safeParse({
        ...result,
        receipt: { ...receipt, actorId: "actor_other" },
      }).success,
    ).toBe(false);
    expect(
      listResult.safeParse({
        items: [pending, pending],
        method: "approval.list",
      }).success,
    ).toBe(false);
  });

  it("keeps answers human-only, and lists the reads and the grant-gated answer as coordinator tools", () => {
    expect(agentExposureOf("approval.respond").access).toBe("human-only");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("approval.respond");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining(["approval.list", "approval.show"]),
    );
    expect(COORDINATOR_TOOL_OPERATIONS).toEqual(
      expect.arrayContaining(["approval.list", "approval.show"]),
    );
    // The Node admits a coordinator's answer under a Project grant (D-199).
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("approval.respond");
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "approval.show",
        parameters: { approvalId: "approval_01" },
      }).success,
    ).toBe(true);
  });

  it("names the approval on its stream item", () => {
    const record = {
      epoch: "epoch_01",
      item: {
        approvalId: "approval_01",
        kind: "approval_request",
        summary: "touch /tmp/outside",
      },
      itemId: "approval_01",
      recordedAt: "2026-10-03T12:00:00.000Z",
      schemaVersion: "maia.session-stream/v1",
      sequence: 3,
      sessionId: "session_01",
      turnId: "turn_01",
      type: "item.started",
    } as const;
    expect(sessionStreamRecordSchema.parse(record)).toEqual(record);
  });
});
