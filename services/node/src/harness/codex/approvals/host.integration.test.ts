import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeToolRulesService } from "../../../tool-rules/index.js";
import {
  askedTurn,
  type Asking,
  type FixtureDatabase,
  hostAsking,
  replyTo,
  unansweredTurn,
} from "../testing/approval-fixture.js";
import { useSessionFixture } from "../testing/session-fixture.js";

useSessionFixture();

const AT = "2026-10-01T12:00:00.000Z";

/** A canonical checkout whose `.maia/tool-rules.json` holds `rules`. */
const checkout = async (rules: unknown): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-tool-rules-"));
  await mkdir(join(root, ".maia"));
  await writeFile(
    join(root, ".maia", "tool-rules.json"),
    JSON.stringify({ rules, schemaVersion: 1 }),
  );
  return root;
};

/** The test Project's first repository at `root`, and the Node's rules over it. */
const rulesAt = (root: string) => (database: FixtureDatabase) => {
  database
    .prepare(
      `INSERT INTO repositories(repository_id, project_id, name, location_id, root_path, root_path_key,
      root_device, root_inode, git_common_directory, git_common_directory_key, git_common_device,
      git_common_inode, vcs, revision, created_at, updated_at)
      VALUES ('repository_rules', 'project_ports', 'repo', 'location_rules', ?, ?, '1', '1', ?, ?, '2', '2', 'git', 1, ?, ?)`,
    )
    .run(root, root, join(root, ".git"), join(root, ".git"), AT, AT);
  return makeToolRulesService({ database }).verdict;
};

const onlyApproval = async (asking: Asking) => {
  const listed = await Effect.runPromise(
    asking.approvals.list({ limit: 10, pendingOnly: false }),
  );
  expect(listed.items).toHaveLength(1);
  const [approval] = listed.items;
  if (approval === undefined) throw new Error("no approval");
  return approval;
};

const receiptOf = (asking: Asking, approvalId: string) =>
  asking.database
    .prepare(
      "SELECT actor_id AS actorId, method FROM command_receipts WHERE command_id = ?",
    )
    .get(`approval.rule.${approvalId}`);

describe("Project tool rules on a Codex command request", () => {
  it("declines a denied command with no person, and the receipt names the rule", async () => {
    const root = await checkout([
      { action: "deny", kind: "command", prefix: "touch" },
    ]);
    const asking = await hostAsking("ask-command", rulesAt(root));
    await unansweredTurn(asking, "rule");
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "decline" },
    });
    const approval = await onlyApproval(asking);
    expect(approval).toMatchObject({
      kind: "command",
      resolution: {
        actorId: "tool-rule:1",
        reason:
          'Rule 1 of .maia/tool-rules.json denies commands starting "touch".',
      },
      status: "denied",
      summary: "/bin/zsh -lc 'touch /tmp/outside'\n(in /work)",
    });
    expect(receiptOf(asking, approval.approvalId)).toEqual({
      actorId: "tool-rule:1",
      method: "approval.respond",
    });
  });

  it("approves an allowed command with no person, and the receipt names the rule", async () => {
    const root = await checkout([
      { action: "deny", kind: "command", prefix: "git push --force" },
      { action: "allow", kind: "command", prefix: "touch" },
    ]);
    const asking = await hostAsking("ask-command", rulesAt(root));
    await unansweredTurn(asking, "rule");
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "accept" },
    });
    const approval = await onlyApproval(asking);
    expect(approval).toMatchObject({
      resolution: { actorId: "tool-rule:2" },
      status: "approved",
    });
    expect(receiptOf(asking, approval.approvalId)).toEqual({
      actorId: "tool-rule:2",
      method: "approval.respond",
    });
  });

  it("keeps a command behind an ask rule for a person, before a later allow", async () => {
    const root = await checkout([
      { action: "ask", kind: "command", prefix: "touch" },
      { action: "allow", kind: "command", prefix: "touch" },
    ]);
    const asking = await hostAsking("ask-command", rulesAt(root));
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        approvalId: pending.approvalId,
        commandId: "command_approve_ruled",
        decision: "approve",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval.status).toBe("pending");
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "accept" },
    });
    const shown = await Effect.runPromise(
      asking.approvals.show(approval.approvalId),
    );
    expect(shown.approval.resolution?.actorId).toBe("actor_local_user");
    expect(receiptOf(asking, approval.approvalId)).toBeUndefined();
  });

  it("asks a person as before when the rules file is invalid", async () => {
    const root = await checkout([{ action: "allow", kind: "command" }]);
    const asking = await hostAsking("ask-command", rulesAt(root));
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        approvalId: pending.approvalId,
        commandId: "command_deny_invalid",
        decision: "deny",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval.status).toBe("pending");
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "decline" },
    });
  });
});
