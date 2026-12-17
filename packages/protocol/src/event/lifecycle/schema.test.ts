import { describe, expect, it } from "vitest";

import { findEventKind } from "../index.js";

const payloadOf = (kind: string, payload: unknown): boolean =>
  findEventKind(kind)?.payloadSchema?.safeParse(payload).success ?? false;

describe("lifecycle event kinds", () => {
  it("registers the lifecycle kinds as public with strict payloads", () => {
    ["admission.refused", "node.started", "node.stopping"].forEach((kind) => {
      expect(findEventKind(kind)).toMatchObject({
        exposure: "public",
        maxPayloadBytes: 256,
      });
    });
    expect(payloadOf("node.started", { previousShutdown: "unclean" })).toBe(
      true,
    );
    expect(payloadOf("node.stopping", { reason: "stop" })).toBe(true);
    expect(
      payloadOf("admission.refused", {
        reasonClass: "saturated",
        scope: "session.create",
      }),
    ).toBe(true);
  });
  it("registers the memory crossing as a public kind with a strict payload", () => {
    expect(findEventKind("node.memory.changed")).toMatchObject({
      exposure: "public",
      maxPayloadBytes: 256,
      source: "node",
    });
    const crossing = {
      availablePercent: 9.5,
      level: "refuse",
      previousLevel: "warn",
      thresholdPercent: 10,
    };
    expect(payloadOf("node.memory.changed", crossing)).toBe(true);
    [
      { ...crossing, level: "critical" },
      { ...crossing, availablePercent: 101 },
      { ...crossing, availablePercent: Number.NaN },
      { ...crossing, host: "vps" },
      { level: "refuse" },
    ].forEach((payload) => {
      expect(payloadOf("node.memory.changed", payload)).toBe(false);
    });
  });
  it("registers a re-adopted repository as an internal kind that names the inodes it verified", () => {
    expect(findEventKind("node.repository.readopted")).toMatchObject({
      exposure: "internal",
      maxPayloadBytes: 512,
      source: "node",
    });
    const worktree = {
      fromDevice: "16777233",
      gitCommonInode: "1038872633",
      gitDirectoryInode: "1038872700",
      previousState: "moved",
      rootInode: "1038872650",
      subject: "worktree",
      subjectId: "checkout_01",
      toDevice: "16777231",
    };
    const {
      gitDirectoryInode: _git,
      previousState: _moved,
      ...repository
    } = worktree;
    expect(payloadOf("node.repository.readopted", worktree)).toBe(true);
    expect(
      payloadOf("node.repository.readopted", {
        ...repository,
        subject: "repository",
      }),
    ).toBe(true);
    [
      { ...worktree, toDevice: worktree.fromDevice },
      { ...worktree, previousState: "missing" },
      { ...worktree, rootInode: "-1" },
      { ...worktree, fromDevice: "1".repeat(21) },
      { ...worktree, subject: "project" },
      { ...worktree, rootPath: "/srv/app" },
      {
        fromDevice: "1",
        subject: "worktree",
        subjectId: "checkout_01",
        toDevice: "2",
      },
    ].forEach((payload) => {
      expect(payloadOf("node.repository.readopted", payload)).toBe(false);
    });
  });
  it("rejects lifecycle payloads with unknown fields or free text", () => {
    expect(payloadOf("node.started", { previousShutdown: "crashed" })).toBe(
      false,
    );
    expect(payloadOf("node.stopping", { host: "vps", reason: "stop" })).toBe(
      false,
    );
    expect(
      payloadOf("admission.refused", {
        reasonClass: "too many sessions",
        scope: "session.create",
      }),
    ).toBe(false);
  });
});
