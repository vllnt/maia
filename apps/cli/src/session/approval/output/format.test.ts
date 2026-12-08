import assert from "node:assert/strict";
import test from "node:test";

import {
  formatApprovalResult,
  formatInboxResult,
  formatMergedInbox,
  isApprovalResult,
} from "./format.js";

const answered = {
  approvalId: "approval_02",
  createdAt: "2026-10-03T12:00:00.000Z",
  executor: "claude-code",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: false,
  kind: "question",
  options: [
    { label: "Postgres", optionId: "option_1" },
    { label: "SQLite", optionId: "option_2" },
  ],
  requestDigest: `sha256:${"e".repeat(64)}`,
  resolution: {
    actorId: "actor_local_user",
    answer: "SQLite",
    resolvedAt: "2026-10-03T12:01:00.000Z",
  },
  revision: "2",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_02",
  status: "answered",
  summary: "Database\nWhich one?",
  turnId: "turn_02",
  workspaceId: "workspace_02",
} as const;

void test("approval text shows the question, its options and who answered", () => {
  assert.equal(isApprovalResult({ command: "approval.show" }), true);
  assert.equal(isApprovalResult({ command: "port.lease.list" }), false);
  assert.equal(
    formatApprovalResult({
      command: "approval.show",
      result: { approval: answered, method: "approval.show" },
    }),
    "approval_02\tquestion\tanswered\tsession=session_02\tturn=turn_02\texpires=2026-10-03T12:10:00.000Z\n    Database\n    Which one?\n  --option option_1\tPostgres\n  --option option_2\tSQLite\n  by actor_local_user at 2026-10-03T12:01:00.000Z\n",
  );
  assert.equal(
    formatApprovalResult({
      command: "approval.list",
      result: { items: [], method: "approval.list" },
    }),
    "No worker waits on a person.\n",
  );
});

void test("approval text lists each question of a batch with the option IDs --answers takes, the recommended one marked", () => {
  const { options: _single, resolution: _answer, ...rest } = answered;
  assert.equal(
    formatApprovalResult({
      command: "approval.show",
      result: {
        approval: {
          ...rest,
          questions: [
            {
              options: [
                {
                  description: "A server.",
                  label: "Postgres",
                  optionId: "option_1",
                  recommended: true,
                },
                { label: "SQLite", optionId: "option_2" },
              ],
              question: "Which store?",
            },
            { multiSelect: true, question: "Which checks run?" },
          ],
          status: "pending",
          summary: "Which store?\n\nWhich checks run?",
        },
        method: "approval.show",
      },
    }),
    "approval_02\tquestion\tpending\tsession=session_02\tturn=turn_02\texpires=2026-10-03T12:10:00.000Z\n    Which store?\n    \n    Which checks run?\n  question 1: Which store?\n    option_1\tPostgres (recommended)\tA server.\n    option_2\tSQLite\n  question 2 (one or more): Which checks run?\n",
  );
});

const at = "2026-10-03T12:00:00.000Z";
const item = {
  approvalId: "approval_01",
  createdAt: at,
  itemId: `inbox_${"a".repeat(32)}`,
  kind: "approval",
  principalId: "actor_local_user",
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: "session_01",
  state: "open",
  turnId: "turn_01",
  updatedAt: at,
} as const;
const request = {
  approvalId: "approval_01",
  createdAt: at,
  executor: "codex-cli",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: false,
  kind: "command",
  requestDigest: `sha256:${"d".repeat(64)}`,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_01",
  status: "pending",
  summary: "touch /tmp/outside",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;

void test("inbox text shows the item, then the request it holds", () => {
  assert.equal(
    formatInboxResult({
      command: "inbox.show",
      result: { approval: request, item, method: "inbox.show" },
    }),
    `${item.itemId}\tapproval\topen\tsession_01\t1\t${at}\napproval_01\tcommand\tpending\tsession=session_01\tturn=turn_01\texpires=2026-10-03T12:10:00.000Z\n    touch /tmp/outside\n`,
  );
});

void test("inbox text names the secret a request asks for and the command that sets it", () => {
  const request = {
    createdAt: at,
    itemId: `inbox_${"b".repeat(32)}`,
    kind: "secret_request",
    principalId: "actor_local_user",
    revision: "1",
    schemaVersion: "maia.inbox/v1",
    secretName: "deploy_key",
    sessionId: "session_01",
    state: "open",
    updatedAt: at,
  } as const;
  assert.equal(
    formatInboxResult({
      command: "inbox.show",
      result: { item: request, method: "inbox.show" },
    }),
    `${request.itemId}\tsecret_request deploy_key\topen\tsession_01\t1\t${at}\nSet it with 'maia secret set deploy_key'.\n`,
  );
  assert.match(
    formatInboxResult({
      command: "inbox.list",
      result: { items: [request], method: "inbox.list" },
    }),
    /secret_request deploy_key/u,
  );
});

void test("inbox text names the bot whose proposal an item holds", () => {
  const proposal = {
    botName: "front-desk",
    createdAt: at,
    itemId: `inbox_${"d".repeat(32)}`,
    kind: "confirmation",
    principalId: "actor_local_user",
    revision: "1",
    schemaVersion: "maia.inbox/v1",
    state: "open",
    updatedAt: at,
  } as const;
  assert.match(
    formatInboxResult({
      command: "inbox.list",
      result: { items: [proposal], method: "inbox.list" },
    }),
    / {2}confirmation from front-desk {2}open /u,
  );
});

void test("inbox text names a must-read item's title, prints its text and how to mark it read (MUSTREAD-1)", () => {
  const mustRead = {
    createdAt: at,
    itemId: `inbox_${"c".repeat(32)}`,
    kind: "must_read",
    principalId: "actor_local_user",
    revision: "1",
    schemaVersion: "maia.inbox/v1",
    sessionId: "session_01",
    state: "open",
    title: "Draft: release notes",
    updatedAt: at,
  } as const;
  const row = `${mustRead.itemId}\tmust_read Draft: release notes\topen\tsession_01\t1\t${at}`;
  assert.equal(
    formatInboxResult({
      command: "inbox.show",
      result: {
        item: mustRead,
        markdown: "# Release notes\n\n- one",
        method: "inbox.show",
      },
    }),
    `${row}\n\n# Release notes\n\n- one\n\nMark it read with 'maia inbox settle ${mustRead.itemId}'.\n`,
  );
  assert.match(
    formatInboxResult({
      command: "inbox.list",
      result: { items: [mustRead], method: "inbox.list" },
    }),
    /must_read Draft: release notes/u,
  );
  assert.doesNotMatch(
    formatInboxResult({
      command: "inbox.show",
      result: {
        item: { ...mustRead, revision: "2", state: "settled" },
        markdown: "# Release notes",
        method: "inbox.show",
      },
    }),
    /Mark it read/u,
  );
});

void test("inbox text says when nothing waits and names when a snooze ends", () => {
  assert.equal(
    formatInboxResult({
      command: "inbox.list",
      result: { items: [], method: "inbox.list" },
    }),
    "Nothing waits for you.\n",
  );
  assert.match(
    formatInboxResult({
      command: "inbox.list",
      result: {
        items: [
          {
            ...item,
            snoozedUntil: "2026-10-03T13:00:00.000Z",
            state: "snoozed",
          },
        ],
        method: "inbox.list",
      },
    }),
    /snoozed until 2026-10-03T13:00:00.000Z/u,
  );
});

void test("a merged inbox leads each row with its Node and ends with a Node that failed", () => {
  const text = formatMergedInbox({
    command: "inbox.list",
    result: {
      items: [{ ...item, node: "node-b" }],
      method: "inbox.list",
      nodes: [
        { node: "node-b", reachability: "reachable" },
        {
          error: {
            code: "node_unavailable",
            message: "Node node-c is unreachable.",
            retryable: true,
          },
          node: "node-c",
          reachability: "unknown",
        },
      ],
    },
  });
  assert.match(text, /^NODE\s+ITEM\s+KIND/u);
  assert.match(text, /\nnode-b\s+inbox_a+\s+approval/u);
  assert.match(text, /unknown: node-c: Node node-c is unreachable\.\n$/u);
});
