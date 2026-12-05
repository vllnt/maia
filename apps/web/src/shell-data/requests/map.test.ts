import { type ApprovalShowResult, EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import {
  countedOf,
  decisionOf,
  heldOf,
  peekOfEntry,
  type ReadRequest,
} from "./map";

type Approval = ApprovalShowResult["approval"];

const DIGEST = `sha256:${"a".repeat(64)}`;

const approvalOf = (fields: Partial<Approval> = {}): Approval => ({
  approvalId: "approval_one",
  createdAt: "2026-11-26T10:00:00.000Z",
  executor: EXECUTOR_IDS.claudeCode,
  expiresAt: "2026-11-26T11:00:00.000Z",
  forSessionOffered: true,
  kind: "command",
  requestDigest: DIGEST,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_one",
  status: "pending",
  summary: "pnpm test",
  turnId: "turn_one",
  workspaceId: "workspace_one",
  ...fields,
});

describe("heldOf", () => {
  it("reads a pending command as an approval with the digest that binds the reply", () => {
    expect(heldOf(approvalOf({ reason: "Runs the suite" }))).toEqual({
      digest: DIGEST,
      request: {
        detail: "Runs the suite",
        forSession: true,
        id: "approval_one",
        kind: "approval",
        summary: "pnpm test",
      },
      status: "open",
    });
  });

  it("reads a pending question with the Node's options, keyed by option id", () => {
    const held = heldOf(
      approvalOf({
        kind: "question",
        options: [
          { label: "Pin it", optionId: "option_1" },
          { label: "Leave it", optionId: "option_2" },
        ],
        summary: "Pin the version?",
      }),
    );
    expect(held).toMatchObject({
      request: {
        kind: "question",
        options: [
          { id: "option_1", label: "Pin it" },
          { id: "option_2", label: "Leave it" },
        ],
        summary: "Pin the version?",
      },
      status: "open",
    });
  });

  it("reads one question with its options' descriptions as hints (TP-11)", () => {
    const held = heldOf(
      approvalOf({
        kind: "question",
        options: [
          { label: "Pin it", optionId: "option_1" },
          { label: "Leave it", optionId: "option_2" },
        ],
        questions: [
          {
            options: [
              {
                description: "Same build each time.",
                label: "Pin it",
                optionId: "option_1",
              },
              { label: "Leave it", optionId: "option_2" },
            ],
            question: "Pin the version?",
          },
        ],
        summary: "Pin the version?",
      }),
    );
    expect(held).toMatchObject({
      request: {
        options: [
          { hint: "Same build each time.", id: "option_1", label: "Pin it" },
          { id: "option_2", label: "Leave it" },
        ],
      },
    });
    expect(held).not.toHaveProperty("request.questions");
  });

  it("keeps the option the worker recommends marked, in one question and in several", () => {
    const recommending = {
      options: [
        { label: "Pin it", optionId: "option_1", recommended: true as const },
        { label: "Leave it", optionId: "option_2" },
      ],
      question: "Pin the version?",
    };
    const marked = {
      id: "option_1",
      label: "Pin it",
      recommended: true,
    };
    expect(
      heldOf(
        approvalOf({
          kind: "question",
          questions: [recommending],
          summary: "Pin the version?",
        }),
      ),
    ).toMatchObject({ request: { options: [marked, { id: "option_2" }] } });
    expect(
      heldOf(
        approvalOf({
          kind: "question",
          questions: [recommending, { question: "Why?" }],
          summary: "Pin the version?\n\nWhy?",
        }),
      ),
    ).toMatchObject({
      request: { questions: [{ options: [marked, { id: "option_2" }] }, {}] },
    });
  });

  it("reads several questions, or one that takes several options, as questions answered each on its own (TP-11)", () => {
    const questions = [
      { header: "Store", question: "Which store?" },
      {
        multiSelect: true as const,
        options: [
          { label: "Lint", optionId: "option_1" },
          {
            description: "Unit and e2e.",
            label: "Tests",
            optionId: "option_2",
          },
        ],
        question: "Which checks run?",
      },
    ];
    const asked = [
      {
        header: "Store",
        multiSelect: false,
        options: [],
        question: "Which store?",
      },
      {
        multiSelect: true,
        options: [
          { id: "option_1", label: "Lint" },
          { hint: "Unit and e2e.", id: "option_2", label: "Tests" },
        ],
        question: "Which checks run?",
      },
    ];
    expect(
      heldOf(approvalOf({ kind: "question", questions, summary: "Two" })),
    ).toMatchObject({ request: { options: [], questions: asked } });
    expect(
      heldOf(
        approvalOf({
          kind: "question",
          questions: questions.slice(1),
          summary: "One",
        }),
      ),
    ).toMatchObject({ request: { questions: asked.slice(1) } });
  });

  it("reads anything but a pending request as settled", () => {
    expect(heldOf(approvalOf({ status: "approved" }))).toEqual({
      status: "settled",
    });
    expect(heldOf(approvalOf({ status: "expired" }))).toEqual({
      status: "settled",
    });
  });
});

describe("decisionOf with several questions", () => {
  it("sends each question's answers with the one text they read as", () => {
    expect(
      decisionOf(
        { answers: [["SQLite"], ["Lint", "e2e"]], kind: "answers" },
        {
          id: "approval_one",
          kind: "question",
          options: [],
          questions: [
            { multiSelect: false, options: [], question: "Which store?" },
            { multiSelect: true, options: [], question: "Which checks run?" },
          ],
          summary: "Two",
        },
      ),
    ).toEqual({
      answer: "Which store?\nSQLite\n\nWhich checks run?\nLint, e2e",
      answers: [["SQLite"], ["Lint", "e2e"]],
      decision: "answer",
    });
  });
});

describe("decisionOf", () => {
  it("answers an option with its label, as the worker asked it", () => {
    expect(
      decisionOf({
        answer: { kind: "option", optionId: "option_1", text: "Pin it" },
        kind: "answer",
      }),
    ).toEqual({ answer: "Pin it", decision: "answer" });
  });

  it("approves once, for the whole Session, or denies", () => {
    expect(decisionOf({ forSession: false, kind: "approve" })).toEqual({
      decision: "approve",
    });
    expect(decisionOf({ forSession: true, kind: "approve" })).toEqual({
      decision: "approve_for_session",
    });
    expect(decisionOf({ kind: "deny" })).toEqual({ decision: "deny" });
  });
});

describe("peekOfEntry", () => {
  const open: ReadRequest = heldOf(approvalOf());

  it("hides a request at once when the person sent a reply, and keeps it hidden until a read settles it", () => {
    expect(peekOfEntry({ read: open, sent: true })).toEqual({ status: "sent" });
    expect(peekOfEntry({ read: { status: "settled" }, sent: true })).toEqual({
      status: "settled",
    });
  });

  it("carries the Node's receipt for the reply once it answered", () => {
    expect(
      peekOfEntry({ read: open, receipt: "receipt_one", sent: true }),
    ).toEqual({ receipt: "receipt_one", status: "sent" });
    expect(
      peekOfEntry({
        read: { status: "settled" },
        receipt: "receipt_one",
        sent: true,
      }),
    ).toEqual({ receipt: "receipt_one", status: "settled" });
  });

  it("opens the request again with the Node's words when it refused the reply", () => {
    expect(
      peekOfEntry({ failure: "The request expired.", read: open, sent: false }),
    ).toMatchObject({ failure: "The request expired.", status: "open" });
  });

  it("reads as loading before the first read, and passes the Node's words for one it cannot read", () => {
    expect(peekOfEntry({ sent: false })).toEqual({ status: "loading" });
    expect(
      peekOfEntry({
        read: { status: "unreadable", text: "The Node did not answer." },
        sent: false,
      }),
    ).toEqual({ status: "unreadable", text: "The Node did not answer." });
  });
});

describe("countedOf", () => {
  it("keeps an id while any surface shows it, and drops it when the last one stops", () => {
    const twice = countedOf(countedOf(new Map(), ["a"], 1), ["a", "b"], 1);
    expect([...twice]).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    expect([...countedOf(twice, ["a", "b"], -1)]).toEqual([["a", 1]]);
  });
});
