import { describe, expect, it } from "vitest";

import { findEventKind } from "../../event/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_FILTER_METHODS,
} from "../../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../../session-guard/index.js";

import {
  PR_MERGE_METHODS,
  prMergeConfirmParametersSchema as confirm,
  prMergeConfirmResultSchema as confirmResult,
  prMergePreviewParametersSchema as preview,
  prMergePreviewResultSchema as previewResult,
  PULL_REQUEST_TARGET_TYPE,
  pullRequestTargetId,
} from "./contract.js";

const of = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method);

const AT = "2026-12-07T10:00:00.000Z";
const HEAD = "a".repeat(40);
const target = { commandId: "command_merge", number: 12, repository: "o/r" };
const sealed = {
  ...target,
  headRevision: HEAD,
  inputDigest: "d".repeat(64),
  mergeMethod: "squash",
  proof: "p".repeat(43),
  validUntil: AT,
};
const previewed = {
  ...sealed,
  allowedMethods: ["squash"],
  base: "main",
  head: "maia/ship-it",
  mergeState: "clean",
  method: "pr.merge.preview",
  title: "feat: ship the change",
  url: "https://github.com/o/r/pull/12",
};
const merged = {
  ...target,
  delivery: "new",
  headRevision: HEAD,
  mergeMethod: "squash",
  mergeRevision: "e".repeat(40),
  method: "pr.merge.confirm",
  outcome: "merged",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_merge",
    createdAt: AT,
    eventCursor: "9",
    method: "pr.merge.confirm",
    receiptId: "receipt_2",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "o:r:12", type: "pull-request" },
    updatedAt: AT,
  },
  url: "https://github.com/o/r/pull/12",
};

describe("pr.merge", () => {
  it("names the three merge methods a code host offers, and a pull request as a receipt target", () => {
    expect(PR_MERGE_METHODS).toEqual(["squash", "merge", "rebase"]);
    expect(PULL_REQUEST_TARGET_TYPE).toBe("pull-request");
    expect(pullRequestTargetId("o/r", 12)).toBe("o:r:12");
  });

  it("previews one pull request by repository and number, and takes nothing else", () => {
    [
      target,
      { ...target, expectedHeadRevision: HEAD, mergeMethod: "rebase" },
    ].forEach((candidate) => {
      expect(preview.safeParse(candidate).success).toBe(true);
    });
    [
      { ...target, number: 0 },
      { ...target, repository: "o/.." },
      { ...target, repository: "all" },
      { ...target, mergeMethod: "fast-forward" },
      { ...target, expectedHeadRevision: "main" },
      { ...target, admin: true },
    ].forEach((candidate) => {
      expect(preview.safeParse(candidate).success).toBe(false);
    });
  });

  it("confirms the sealed preview, with the head as the compare-and-set", () => {
    expect(confirm.safeParse(sealed).success).toBe(true);
    [
      { ...sealed, headRevision: undefined },
      { ...sealed, mergeMethod: undefined },
      { ...sealed, proof: "short" },
    ].forEach((candidate) => {
      expect(confirm.safeParse(candidate).success).toBe(false);
    });
  });

  it("previews a method the repository allows, and answers the merge commit", () => {
    expect(previewResult.safeParse(previewed).success).toBe(true);
    [
      { ...previewed, mergeMethod: "merge" },
      { ...previewed, allowedMethods: [] },
      { ...previewed, url: "http://github.com/o/r/pull/12" },
    ].forEach((candidate) => {
      expect(previewResult.safeParse(candidate).success).toBe(false);
    });
    expect(confirmResult.safeParse(merged).success).toBe(true);
    expect(
      confirmResult.safeParse({ ...merged, mergeRevision: "x" }).success,
    ).toBe(false);
  });

  it("travels in the Node envelope; a Session proposes, a person confirms", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "pr.merge.confirm",
        parameters: sealed,
      }).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(previewed).success).toBe(
      true,
    );
    expect(localNodeSuccessResultSchema.safeParse(merged).success).toBe(true);
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("pr.merge.confirm");
    expect(findEventKind("pr.merged")).toBeDefined();
    expect(findEventKind("pr.claimed")).toMatchObject({
      exposure: "internal",
    });
    expect(of("pr.merge.preview")?.projections).toMatchObject({
      agent: { access: "human-only" },
      session: { confirmedBy: "person", group: "pulls" },
    });
    expect(of("pr.merge.confirm")?.projections).not.toHaveProperty("session");
    expect(of("pr.merge.confirm")?.policy.risk).toBe("consequential");
  });

  it("lets only a person confirm a merge: no Session role, agent or bot reader reaches it", () => {
    expect(of("pr.merge.confirm")).toMatchObject({
      policy: {
        confirmation: "trusted-client-required",
        risk: "consequential",
      },
      projections: { agent: { access: "human-only" } },
    });
    expect(
      Object.entries(SESSION_ROLE_OPERATIONS)
        .filter(([, operations]) => operations.includes("pr.merge.confirm"))
        .map(([role]) => role),
    ).toEqual([]);
  });
});
