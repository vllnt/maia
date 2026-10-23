import assert from "node:assert/strict";
import test from "node:test";

import type {
  AgentRecord,
  AgentsChangePreviewResult,
  AgentsListResult,
} from "@maiaos/sdk";

import { formatAgentsResult } from "./format.js";

const at = "2026-10-02T12:00:00.000Z";
const agentId = `agent_${"a".repeat(32)}`;

void test("agents text blanks control bytes in a name and says when a Project has none", () => {
  const result: AgentsListResult = {
    items: [
      {
        contentDigest: `sha256:${"c".repeat(64)}`,
        createdAt: at,
        id: agentId,
        projectId: "project_01",
        revision: "1",
        schemaVersion: "maia.agent/v1",
        spec: {
          accountableActorId: "actor_local_user",
          harness: "pi",
          instruction: "Answer.",
          name: "Bad\u0007name",
          placement: "local",
        },
        state: "active",
        updatedAt: at,
      },
    ],
    method: "agents.list",
    nextCursor: agentId,
  };
  assert.equal(
    formatAgentsResult({ command: result.method, result }),
    `AGENT${" ".repeat(35)}STATE   REVISION  HARNESS  NAME\n${agentId}  active  1         pi       Bad�name\nnext: --after ${agentId}\n`,
  );
  assert.equal(
    formatAgentsResult({
      command: "agents.list",
      result: { items: [], method: "agents.list" },
    }),
    "No Agents.\n",
  );
});

const proposed = {
  accountableActorId: "actor_local_user",
  harness: "codex-cli",
  instruction: "Review pull requests.",
  name: "Reviewer 2",
  placement: "local",
} as const;
const current: AgentRecord = {
  contentDigest: `sha256:${"c".repeat(64)}`,
  createdAt: at,
  id: agentId,
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.agent/v1",
  spec: { ...proposed, harness: "claude-code", name: "Reviewer" },
  state: "active",
  updatedAt: at,
};
const issued = {
  actorId: "actor_local_user",
  agentId,
  commandId: "command_01",
  expiresAt: "2026-10-02T12:00:30.000Z",
  inputDigest: `sha256:${"d".repeat(64)}`,
  issuedAt: at,
  method: "agents.change.preview",
  proof: "p".repeat(43),
} as const;
const header = `${agentId}\tcommand=command_01\texpires=2026-10-02T12:00:30.000Z`;
const preview = (result: AgentsChangePreviewResult) =>
  formatAgentsResult({ command: result.method, result });

void test("a preview shows the whole proposed Agent before anyone confirms it", () => {
  assert.equal(
    preview({
      ...issued,
      change: {
        agentId,
        expectedRevision: "1",
        kind: "revise",
        spec: proposed,
      },
      current,
    }),
    `revise\t${header}\nproject=project_01\tname=Reviewer 2\tharness=codex-cli\naccountable=actor_local_user\tplacement=local\nReview pull requests.\ncurrent\t${agentId}\tactive\t1\tclaude-code\tReviewer\n`,
  );
  assert.equal(
    preview({
      ...issued,
      change: { kind: "create", projectId: "project_02", spec: proposed },
    }),
    `create\t${header}\nproject=project_02\tname=Reviewer 2\tharness=codex-cli\naccountable=actor_local_user\tplacement=local\nReview pull requests.\n`,
  );
  assert.equal(
    preview({
      ...issued,
      change: { agentId, expectedRevision: "1", kind: "disable" },
      current,
    }),
    `disable\t${header}\nproject=project_01\ncurrent\t${agentId}\tactive\t1\tclaude-code\tReviewer\n`,
  );
});
