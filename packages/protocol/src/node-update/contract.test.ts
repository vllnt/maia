import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  nodeUpdatePauseParametersSchema,
  nodeUpdatePauseResultSchema,
  nodeUpdateResumeParametersSchema,
  nodeUpdateResumeResultSchema,
  nodeUpdateRollbackConfirmParametersSchema,
  nodeUpdateRollbackConfirmResultSchema,
  nodeUpdateRollbackPreviewParametersSchema,
  nodeUpdateRollbackPreviewResultSchema,
  nodeUpdateShowResultSchema,
} from "./index.js";

const confirmation = {
  commandId: "cmd-1",
  from: "0.1.0-b",
  inputDigest: "a".repeat(64),
  node: "node-a",
  proof: "A".repeat(43),
  revision: "0",
  validUntil: "2026-11-21T10:00:30.000Z",
};

describe("node update contract", () => {
  it("shows what the updater remembers about each Node it maintains", () => {
    expect(
      nodeUpdateShowResultSchema.safeParse({
        method: "node.update.show",
        nodes: [
          {
            failed: "0.1.0-c",
            name: "node-a",
            reachedAt: "2026-11-21T09:00:00.000Z",
            repair: "Restore the backup by hand.",
            rollbackRequested: true,
            version: "0.1.0-b",
          },
          { installing: "0.1.0-c", name: "node-b" },
        ],
        paused: true,
        reason: "freeze for a demo",
        revision: "3",
      }).success,
    ).toBe(true);
    [
      { nodes: [{ name: "Node A" }] },
      { nodes: [{ name: "node-a", version: "../1" }] },
      { paused: "yes" },
    ].forEach((patch) => {
      expect(
        nodeUpdateShowResultSchema.safeParse({
          method: "node.update.show",
          nodes: [],
          paused: false,
          revision: "0",
          ...patch,
        }).success,
      ).toBe(false);
    });
  });

  it("takes a command id and an optional reason to pause, and a command id to resume", () => {
    expect(
      nodeUpdatePauseParametersSchema.safeParse({
        commandId: "cmd-1",
        reason: "freeze",
      }).success,
    ).toBe(true);
    expect(
      nodeUpdatePauseParametersSchema.safeParse({ commandId: "cmd-1" }).success,
    ).toBe(true);
    expect(
      nodeUpdatePauseParametersSchema.safeParse({
        commandId: "cmd-1",
        reason: "x".repeat(257),
      }).success,
    ).toBe(false);
    expect(nodeUpdatePauseParametersSchema.safeParse({}).success).toBe(false);
    expect(
      nodeUpdateResumeParametersSchema.safeParse({ commandId: "cmd-1" })
        .success,
    ).toBe(true);
    expect(nodeUpdateResumeParametersSchema.safeParse({}).success).toBe(false);
  });

  it("answers a pause and a resume with the state they left and their receipt", () => {
    expect(
      nodeUpdatePauseResultSchema.safeParse({
        method: "node.update.pause",
        paused: true,
        receiptId: "receipt-1",
        replayed: false,
        revision: "1",
      }).success,
    ).toBe(true);
    expect(
      nodeUpdatePauseResultSchema.safeParse({
        method: "node.update.pause",
        paused: false,
        receiptId: "receipt-1",
        replayed: false,
        revision: "1",
      }).success,
    ).toBe(false);
    expect(
      nodeUpdateResumeResultSchema.safeParse({
        method: "node.update.resume",
        paused: false,
        receiptId: "receipt-2",
        replayed: true,
        revision: "2",
      }).success,
    ).toBe(true);
  });

  it("names one Node to preview a rollback of, never a pattern or a path", () => {
    expect(
      nodeUpdateRollbackPreviewParametersSchema.safeParse({
        commandId: "cmd-1",
        node: "node-a",
      }).success,
    ).toBe(true);
    ["*", "node-a/../b", "Node-A", "", "-a", "node-a,node-b"].forEach(
      (node) => {
        expect(
          nodeUpdateRollbackPreviewParametersSchema.safeParse({
            commandId: "cmd-1",
            node,
          }).success,
        ).toBe(false);
      },
    );
  });

  it("carries the proof of a preview into the confirmation that repeats it", () => {
    expect(
      nodeUpdateRollbackPreviewResultSchema.safeParse({
        ...confirmation,
        method: "node.update.rollback.preview",
      }).success,
    ).toBe(true);
    expect(
      nodeUpdateRollbackConfirmParametersSchema.safeParse(confirmation).success,
    ).toBe(true);
    [
      { proof: "short" },
      { inputDigest: "sha256:abc" },
      { validUntil: "tomorrow" },
      { revision: "-1" },
      { from: "" },
      { node: "node a" },
    ].forEach((patch) => {
      expect(
        nodeUpdateRollbackConfirmParametersSchema.safeParse({
          ...confirmation,
          ...patch,
        }).success,
      ).toBe(false);
    });
    expect(
      nodeUpdateRollbackConfirmParametersSchema.safeParse({
        ...confirmation,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("answers a confirmation with the version it leaves and a receipt", () => {
    expect(
      nodeUpdateRollbackConfirmResultSchema.safeParse({
        from: "0.1.0-b",
        method: "node.update.rollback.confirm",
        node: "node-a",
        receiptId: "receipt-1",
        replayed: false,
        revision: "1",
      }).success,
    ).toBe(true);
  });

  it("joins the local Node request and result unions", () => {
    [
      { method: "node.update.show", parameters: {} },
      { method: "node.update.pause", parameters: { commandId: "cmd-1" } },
      { method: "node.update.resume", parameters: { commandId: "cmd-1" } },
      {
        method: "node.update.rollback.preview",
        parameters: { commandId: "cmd-1", node: "node-a" },
      },
      { method: "node.update.rollback.confirm", parameters: confirmation },
    ].forEach((request) => {
      expect(localNodeRequestPayloadSchema.safeParse(request).success).toBe(
        true,
      );
    });
    expect(
      localNodeSuccessResultSchema.safeParse({
        method: "node.update.resume",
        paused: false,
        receiptId: "receipt-2",
        replayed: false,
        revision: "2",
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.update.rollback.confirm",
        parameters: { commandId: "cmd-1", node: "node-a" },
      }).success,
    ).toBe(false);
  });
});
