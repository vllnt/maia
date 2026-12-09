import type { LocalNodeCallResult } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { shipReceipt, shipReview } from "./ship";

const PREVIEW: LocalNodeCallResult<"session.git.ship.preview"> = {
  body: "",
  branch: "maia/workspace_01",
  commandId: "command_ship",
  commit: {
    author: { email: "1+octo@users.noreply.github.com", name: "Octo" },
    message: "Fix the login page\n\nDetails.",
  },
  deletions: 1,
  draft: false,
  files: [
    { deletions: 1, insertions: 3, path: "src/app.ts", status: "modified" },
  ],
  headRevision: "a".repeat(40),
  inputDigest: "d".repeat(64),
  insertions: 3,
  message: "Fix the login page\n\nDetails.",
  method: "session.git.ship.preview",
  proof: "p".repeat(43),
  pullRequest: { action: "create", base: "main" },
  push: { branch: "maia/workspace_01", commits: 1, repository: "acme/app" },
  sessionId: "session_01",
  title: "Fix the login page",
  totalFiles: 1,
  tree: "c".repeat(40),
  validUntil: "2026-12-07T10:00:30.000Z",
};

describe("a ship in the person's words", () => {
  it("names the commit, its author, the push and the pull request it opens before the person confirms", () => {
    expect(shipReview(PREVIEW)).toEqual({
      confirm: "Ship",
      description:
        "It commits 1 file (+3 −1) as “Fix the login page” by Octo <1+octo@users.noreply.github.com>. It pushes 1 commit to acme/app on maia/workspace_01, then opens a pull request into main titled “Fix the login page”. Nothing changes until you confirm.",
      title: "Ship maia/workspace_01?",
    });
  });

  it("says when nothing is left to commit and the open pull request it updates", () => {
    const { commit: _commit, message: _message, ...rest } = PREVIEW;
    expect(
      shipReview({
        ...rest,
        draft: true,
        files: [],
        pullRequest: {
          action: "update",
          base: "main",
          number: 4,
          url: "https://github.com/acme/app/pull/4",
        },
        push: { ...PREVIEW.push, commits: 2 },
        totalFiles: 0,
      }).description,
    ).toBe(
      "Nothing is left to commit. It pushes 2 commits to acme/app on maia/workspace_01, then updates pull request #4 titled “Fix the login page”. Nothing changes until you confirm.",
    );
  });

  it("names the pull request and the receipt, and a retry's first receipt", () => {
    const shipped = {
      delivery: "new" as const,
      pullRequest: {
        action: "created" as const,
        number: 7,
        url: "https://github.com/acme/app/pull/7",
      },
      receipt: { receiptId: "receipt_ship" },
    };
    expect(shipReceipt(shipped)).toBe(
      "Shipped: pull request #7 created, https://github.com/acme/app/pull/7. Receipt receipt_ship.",
    );
    expect(shipReceipt({ ...shipped, delivery: "duplicate" })).toMatch(
      /^Already shipped: /u,
    );
  });
});
