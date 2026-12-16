import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  insertSession,
  openPortLeaseDatabase,
} from "../testing/port-lease-database.js";

import { makeToolRulesService } from "./service.js";

const AT = "2026-10-01T12:00:00.000Z";
const SHA = "a".repeat(40);

/** A Session whose worktree sits beside the canonical checkout, whose rules allow every change there. */
const sessionInWorktree = async () => {
  const canonical = await mkdtemp(join(tmpdir(), "maia-tool-rules-canonical-"));
  const worktree = await mkdtemp(join(tmpdir(), "maia-tool-rules-worktree-"));
  await mkdir(join(canonical, ".maia"));
  await writeFile(
    join(canonical, ".maia", "tool-rules.json"),
    JSON.stringify({
      rules: [
        { action: "allow", kind: "file_change", path: "**" },
        { action: "allow", kind: "file_change", path: "../**" },
      ],
      schemaVersion: 1,
    }),
  );
  const database = openPortLeaseDatabase();
  insertSession(database, "session_rules");
  database
    .prepare(
      `INSERT INTO repositories(repository_id, project_id, name, location_id, root_path, root_path_key,
      root_device, root_inode, git_common_directory, git_common_directory_key, git_common_device,
      git_common_inode, vcs, revision, created_at, updated_at)
      VALUES ('repository_rules', 'project_ports', 'repo', 'location_rules', ?, ?, '1', '1', ?, ?, '2', '2', 'git', 1, ?, ?)`,
    )
    .run(
      canonical,
      canonical,
      join(canonical, ".git"),
      join(canonical, ".git"),
      AT,
      AT,
    );
  database
    .prepare(
      `INSERT INTO workspace_checkouts(checkout_id, workspace_id, repository_id, role, location_id,
      path, path_key, checkout_mode, branch, base_revision, head_revision, dirty, ownership_kind,
      cleanup_policy, creation_receipt_id, state, revision, created_at, updated_at)
      VALUES ('checkout_rules', 'workspace_ports', 'repository_rules', 'primary', 'location_rules',
      ?, ?, 'git-worktree', 'work', ?, ?, 0, 'imported', 'unregister-only', NULL, 'ready', 1, ?, ?)`,
    )
    .run(worktree, worktree, SHA, SHA, AT, AT);
  const rules = makeToolRulesService({ database });
  const verdictOn = (path: string) =>
    Effect.runPromise(
      rules.verdict({
        sessionId: "session_rules",
        subject: { kind: "file_change", paths: [path] },
      }),
    );
  return { canonical, verdictOn, worktree };
};

describe("a Session's rules over the canonical checkout", () => {
  it("allows a change in the worktree, and in the canonical checkout outside .maia", async () => {
    const { canonical, verdictOn, worktree } = await sessionInWorktree();
    expect(await verdictOn(join(worktree, "src", "a.ts"))).toMatchObject({
      action: "allow",
      number: 1,
    });
    expect(await verdictOn(join(canonical, "src", "a.ts"))).toMatchObject({
      action: "allow",
      number: 2,
    });
  });

  it("leaves a change to the canonical checkout's rules file to a person, from another worktree", async () => {
    const { canonical, verdictOn } = await sessionInWorktree();
    expect(
      await verdictOn(join(canonical, ".maia", "tool-rules.json")),
    ).toBeUndefined();
  });
});
