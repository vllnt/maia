import { describe, expect, it } from "vitest";

import { findEventKind } from "../../event/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
} from "../../local-node/index.js";

import {
  MAX_SHIP_BODY_BYTES,
  MAX_SHIP_TITLE_BYTES,
  sessionGitShipConfirmParametersSchema as confirm,
  sessionGitShipConfirmResultSchema as confirmResult,
  sessionGitShipPreviewParametersSchema as preview,
  sessionGitShipPreviewResultSchema as previewResult,
} from "./contract.js";

const of = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method);

const AT = "2026-12-07T10:00:00.000Z";
const HEAD = "a".repeat(40);
const TREE = "b".repeat(40);

const sealed = {
  body: "## Summary\n\nShips the change.",
  commandId: "command_ship",
  draft: false,
  headRevision: HEAD,
  inputDigest: "d".repeat(64),
  message: "feat: ship the change\n\nWhy it ships.",
  proof: "p".repeat(43),
  sessionId: "session_1",
  title: "feat: ship the change",
  tree: TREE,
  validUntil: AT,
};

const previewed = {
  ...sealed,
  branch: "maia/ship-it",
  commit: {
    author: { email: "1+person@users.noreply.example.com", name: "person" },
    message: sealed.message,
  },
  deletions: 1,
  files: [
    { deletions: 1, insertions: 2, path: "src/a.ts", status: "modified" },
  ],
  insertions: 2,
  method: "session.git.ship.preview",
  pullRequest: { action: "create", base: "main" },
  push: { branch: "maia/ship-it", commits: 1, repository: "owner/repo" },
  totalFiles: 1,
};

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_ship",
  createdAt: AT,
  eventCursor: "7",
  method: "session.git.ship.confirm",
  receiptId: "receipt_1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_1", type: "session" },
  updatedAt: AT,
};

const shipped = {
  branch: "maia/ship-it",
  commandId: "command_ship",
  committed: true,
  delivery: "new",
  method: "session.git.ship.confirm",
  pullRequest: {
    action: "created",
    number: 12,
    url: "https://github.com/owner/repo/pull/12",
  },
  receipt,
  repository: "owner/repo",
  revision: "c".repeat(40),
  sessionId: "session_1",
};

describe("session.git.ship", () => {
  it("previews a Session's ship with optional edits and takes nothing else", () => {
    [
      { commandId: "command_ship", sessionId: "session_1" },
      {
        body: "",
        commandId: "command_ship",
        draft: true,
        expectedHeadRevision: HEAD,
        expectedTree: TREE,
        message: "fix: one line",
        sessionId: "session_1",
        title: "fix: one line",
      },
    ].forEach((candidate) => {
      expect(preview.safeParse(candidate).success).toBe(true);
    });
    [
      { commandId: "command_ship" },
      { commandId: "c".repeat(119), sessionId: "session_1" },
      { commandId: "command_ship", force: true, sessionId: "session_1" },
      { commandId: "command_ship", sessionId: "session_1", title: "a\nb" },
      { commandId: "command_ship", message: "   ", sessionId: "session_1" },
      {
        commandId: "command_ship",
        message: "bell\u0007",
        sessionId: "session_1",
      },
      {
        commandId: "command_ship",
        sessionId: "session_1",
        title: "t".repeat(MAX_SHIP_TITLE_BYTES + 1),
      },
      {
        body: "b".repeat(MAX_SHIP_BODY_BYTES + 1),
        commandId: "command_ship",
        sessionId: "session_1",
      },
      {
        commandId: "command_ship",
        expectedHeadRevision: "HEAD",
        sessionId: "session_1",
      },
    ].forEach((candidate) => {
      expect(preview.safeParse(candidate).success).toBe(false);
    });
  });

  it("confirms the sealed preview, bound to the head and the snapshot tree", () => {
    expect(confirm.safeParse(sealed).success).toBe(true);
    const { message: _message, ...clean } = sealed;
    expect(confirm.safeParse(clean).success).toBe(true);
    [
      { ...sealed, headRevision: undefined },
      { ...sealed, tree: undefined },
      { ...sealed, proof: "p".repeat(42) },
      { ...sealed, inputDigest: "D".repeat(64) },
      { ...sealed, branch: "main" },
    ].forEach((candidate) => {
      expect(confirm.safeParse(candidate).success).toBe(false);
    });
  });

  it("previews the commit, the files, the push and the pull request it would open", () => {
    expect(previewResult.safeParse(previewed).success).toBe(true);
    const { commit: _commit, message: _message, ...clean } = previewed;
    expect(
      previewResult.safeParse({
        ...clean,
        files: [],
        pullRequest: {
          action: "update",
          base: "main",
          number: 12,
          url: "https://github.com/owner/repo/pull/12",
        },
        totalFiles: 0,
      }).success,
    ).toBe(true);
    [
      { ...previewed, commit: undefined },
      { ...previewed, message: "another message" },
      { ...previewed, totalFiles: 0 },
      { ...previewed, pullRequest: { action: "update", base: "main" } },
      {
        ...previewed,
        pullRequest: { action: "create", base: "main", number: 3 },
      },
      { ...previewed, branch: "main", push: { ...previewed.push } },
      { ...previewed, pullRequest: { action: "merge", base: "main" } },
    ].forEach((candidate) => {
      expect(previewResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("answers the pushed revision and the pull request under its receipt", () => {
    expect(confirmResult.safeParse(shipped).success).toBe(true);
    expect(
      confirmResult.safeParse({
        ...shipped,
        committed: false,
        delivery: "duplicate",
        linkId: "link_1",
        pullRequest: { ...shipped.pullRequest, action: "updated" },
      }).success,
    ).toBe(true);
    [
      { ...shipped, revision: "main" },
      { ...shipped, pullRequest: { ...shipped.pullRequest, number: 0 } },
      { ...shipped, receipt: undefined },
      { ...shipped, token: "secret" },
    ].forEach((candidate) => {
      expect(confirmResult.safeParse(candidate).success).toBe(false);
    });
  });

  it("travels in the Node envelope and its receipt is filterable", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.git.ship.preview",
        parameters: { commandId: "command_ship", sessionId: "session_1" },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.git.ship.confirm",
        parameters: sealed,
      }).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(previewed).success).toBe(
      true,
    );
    expect(localNodeSuccessResultSchema.safeParse(shipped).success).toBe(true);
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("session.git.ship.confirm");
    expect(RECEIPT_LIST_FILTER_METHODS).not.toContain(
      "session.git.ship.preview",
    );
    expect(findEventKind("pr.shipped")).toBeDefined();
  });

  it("lets a Session propose a ship and a person alone confirm it", () => {
    const proposed = of("session.git.ship.preview");
    const confirmed = of("session.git.ship.confirm");
    expect(proposed?.projections).toMatchObject({
      agent: { access: "human-only" },
      session: { confirmedBy: "person", group: "pulls" },
    });
    expect(confirmed?.projections.agent.access).toBe("human-only");
    expect(confirmed?.projections).not.toHaveProperty("session");
    expect(confirmed?.policy).toMatchObject({
      confirmation: "trusted-client-required",
      idempotency: "command-id",
      receipt: "required",
      risk: "consequential",
    });
  });
});
