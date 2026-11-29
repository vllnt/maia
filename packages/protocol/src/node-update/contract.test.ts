import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  NODE_UPDATE_FEATURE,
  nodeUpdateApplyConfirmParametersSchema,
  nodeUpdateApplyConfirmResultSchema,
  nodeUpdateApplyPreviewParametersSchema,
  nodeUpdateApplyPreviewResultSchema,
  nodeUpdateCheckResultSchema,
  nodeUpdatePauseParametersSchema,
  nodeUpdatePauseResultSchema,
  nodeUpdatePolicyGetResultSchema,
  nodeUpdatePolicySetParametersSchema,
  nodeUpdatePolicySetResultSchema,
  nodeUpdateResumeParametersSchema,
  nodeUpdateResumeResultSchema,
  nodeUpdateRollbackConfirmParametersSchema,
  nodeUpdateRollbackConfirmResultSchema,
  nodeUpdateRollbackPreviewParametersSchema,
  nodeUpdateRollbackPreviewResultSchema,
  nodeUpdateShowResultSchema,
  nodeUpdateStatusResultSchema,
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

const nil: null = JSON.parse("null");

const check = {
  available: "0.1.0-c",
  channel: "canary",
  checkedAt: "2026-11-21T09:00:00.000Z",
  current: "0.1.0-b",
  method: "node.update.check",
  node: "node-a",
  paused: { reason: "freeze" },
  policy: { revision: "2", value: "notify" },
  requested: nil,
  revision: "3",
  web: nil,
};

const applyConfirmation = { ...confirmation, to: "0.1.0-c" };

describe("node update policy and check contract", () => {
  it("accepts only the three policy words, with the revision the caller saw, to set the policy", () => {
    ["automatic", "notify", "manual"].forEach((value) => {
      expect(
        nodeUpdatePolicySetParametersSchema.safeParse({
          commandId: "cmd-1",
          revision: "0",
          value,
        }).success,
      ).toBe(true);
    });
    [
      { value: "Automatic" },
      { value: "" },
      { value: "off" },
      { revision: "-1" },
      { revision: undefined },
      { commandId: undefined },
      { extra: true },
    ].forEach((patch) => {
      expect(
        nodeUpdatePolicySetParametersSchema.safeParse({
          commandId: "cmd-1",
          revision: "0",
          value: "manual",
          ...patch,
        }).success,
      ).toBe(false);
    });
  });

  it("answers a get with the policy the updater applies, flagging a file it cannot read", () => {
    const get = {
      method: "node.update.policy.get",
      revision: "0",
      value: "automatic",
    };
    expect(nodeUpdatePolicyGetResultSchema.safeParse(get).success).toBe(true);
    expect(
      nodeUpdatePolicyGetResultSchema.safeParse({
        ...get,
        unreadable: true,
        value: "manual",
      }).success,
    ).toBe(true);
    expect(
      nodeUpdatePolicyGetResultSchema.safeParse({ ...get, unreadable: false })
        .success,
    ).toBe(false);
    expect(
      nodeUpdatePolicyGetResultSchema.safeParse({ ...get, value: "off" })
        .success,
    ).toBe(false);
  });

  it("answers a set with the policy it wrote and its receipt", () => {
    const set = {
      method: "node.update.policy.set",
      receiptId: "receipt-1",
      replayed: false,
      revision: "1",
      value: "notify",
    };
    expect(nodeUpdatePolicySetResultSchema.safeParse(set).success).toBe(true);
    expect(
      nodeUpdatePolicySetResultSchema.safeParse({ ...set, value: "off" })
        .success,
    ).toBe(false);
  });

  it("answers a check with what the last run found, beside the policy and the pause", () => {
    expect(nodeUpdateCheckResultSchema.safeParse(check).success).toBe(true);
    expect(
      nodeUpdateCheckResultSchema.safeParse({
        ...check,
        available: nil,
        checkedAt: nil,
        node: nil,
        paused: nil,
      }).success,
    ).toBe(true);
    expect(
      nodeUpdateCheckResultSchema.safeParse({
        ...check,
        requested: { at: "2026-11-21T09:05:00.000Z", version: "0.1.0-c" },
      }).success,
    ).toBe(true);
    const at = "2026-11-21T09:05:00.000Z";
    [
      { failure: nil, live: nil },
      { failure: nil, live: { at, version: "0.1.0-b" } },
      {
        failure: { at, attempts: 3, text: "x".repeat(256), version: "0.1.0-c" },
        live: nil,
      },
    ].forEach((web) => {
      expect(
        nodeUpdateCheckResultSchema.safeParse({ ...check, web }).success,
      ).toBe(true);
    });
    [
      { requested: undefined },
      { requested: { version: "0.1.0-c" } },
      { requested: { at: "tomorrow", version: "0.1.0-c" } },
      {
        requested: {
          at: "2026-11-21T09:05:00.000Z",
          extra: true,
          version: "0.1.0-c",
        },
      },
      { web: {} },
      { web: { failure: nil } },
      { web: { extra: true, failure: nil, live: nil } },
      { web: { failure: nil, live: { at: "2026-11-21T09:00:00.000Z" } } },
      { web: { failure: nil, live: { at: "yesterday", version: "0.1.0-c" } } },
      {
        web: {
          failure: {
            at: "2026-11-21T09:00:00.000Z",
            attempts: 0,
            text: "x",
            version: "0.1.0-c",
          },
          live: nil,
        },
      },
      {
        web: {
          failure: {
            at: "2026-11-21T09:00:00.000Z",
            attempts: 1,
            text: "x".repeat(257),
            version: "0.1.0-c",
          },
          live: nil,
        },
      },
      { channel: "Canary" },
      { current: nil },
      { available: "../1" },
      { policy: "notify" },
      { policy: { revision: "2", value: "off" } },
      { paused: { reason: "x".repeat(257) } },
      { extra: true },
    ].forEach((patch) => {
      expect(
        nodeUpdateCheckResultSchema.safeParse({ ...check, ...patch }).success,
      ).toBe(false);
    });
    expect(
      nodeUpdateCheckResultSchema.safeParse({ ...check, paused: {} }).success,
    ).toBe(true);
  });

  it("joins the local Node request and result unions", () => {
    [
      { method: "node.update.check", parameters: {} },
      { method: "node.update.policy.get", parameters: {} },
      {
        method: "node.update.policy.set",
        parameters: { commandId: "cmd-1", revision: "0", value: "manual" },
      },
    ].forEach((request) => {
      expect(localNodeRequestPayloadSchema.safeParse(request).success).toBe(
        true,
      );
    });
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.update.policy.set",
        parameters: { commandId: "cmd-1", value: "manual" },
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.update.check",
        parameters: { extra: true },
      }).success,
    ).toBe(false);
    expect(localNodeSuccessResultSchema.safeParse(check).success).toBe(true);
  });

  it("describes the policy change as a reversible receipt with a revision guard, and the two reads as plain reads", () => {
    const byMethod = new Map(
      NODE_UPDATE_FEATURE.operations.map((operation) => [
        operation.method,
        operation,
      ]),
    );
    const set = byMethod.get("node.update.policy.set");
    const pause = byMethod.get("node.update.pause");
    expect(set?.policy).toEqual({ ...pause?.policy, revisionGuard: true });
    expect(set?.projections).toMatchObject({
      agent: { access: "unsupported" },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    });
    const reads = ["node.update.check", "node.update.policy.get"] as const;
    reads.forEach((method) => {
      const read = byMethod.get(method);
      expect(read?.policy).toEqual(byMethod.get("node.update.show")?.policy);
      expect(read?.projections).toMatchObject({
        cli: true,
        coordinator: false,
        paired: true,
      });
    });
  });
});

const idleStatus = {
  blocking: [],
  blockingTotal: 0,
  idle: true,
  last: nil,
  method: "node.update.status",
  settings: nil,
  waiting: nil,
};

const waitingStatus = {
  ...idleStatus,
  blocking: [
    { sessionId: "session_01", why: "starting" },
    { sessionId: "session_02", why: "stopping" },
    { sessionId: "session_03", why: "recovering" },
    { sessionId: "session_04", why: "waiting-approval" },
    { sessionId: "session_05", why: "turn" },
  ],
  blockingTotal: 5,
  idle: false,
  last: {
    at: "2026-11-21T08:00:00.000Z",
    outcome: "restarted-busy",
    text: "x".repeat(256),
    version: "0.1.0-b",
  },
  settings: { busyRestartMinutes: 30, idleWaitMinutes: 10, soakMinutes: 60 },
  waiting: { since: "2026-11-21T09:00:00.000Z", version: "0.1.0-c" },
};

const blockingOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    sessionId: `session_${String(index)}`,
    why: "turn",
  }));

describe("node update status contract", () => {
  it("answers a status with whether the Node is idle, what blocks it and what the updater waits for", () => {
    expect(nodeUpdateStatusResultSchema.safeParse(idleStatus).success).toBe(
      true,
    );
    expect(nodeUpdateStatusResultSchema.safeParse(waitingStatus).success).toBe(
      true,
    );
    ["updated", "failed", "rolled-back", "restarted-busy"].forEach(
      (outcome) => {
        expect(
          nodeUpdateStatusResultSchema.safeParse({
            ...idleStatus,
            last: { at: "2026-11-21T08:00:00.000Z", outcome, version: "1.0.0" },
          }).success,
        ).toBe(true);
      },
    );
  });

  it("lists at most 32 blocking Sessions beside a count that may exceed it", () => {
    expect(
      nodeUpdateStatusResultSchema.safeParse({
        ...waitingStatus,
        blocking: blockingOf(32),
        blockingTotal: 40,
      }).success,
    ).toBe(true);
    expect(
      nodeUpdateStatusResultSchema.safeParse({
        ...waitingStatus,
        blocking: blockingOf(33),
        blockingTotal: 40,
      }).success,
    ).toBe(false);
  });

  it("refuses an excess key at every level, an unknown reason and an unknown outcome", () => {
    const { last, settings, waiting } = waitingStatus;
    [
      { extra: true },
      { revision: "3" },
      { blocking: [{ extra: true, sessionId: "session_01", why: "turn" }] },
      { blocking: [{ sessionId: "session_01", why: "running" }] },
      { blocking: [{ sessionId: "session_01", why: "idle" }] },
      { blocking: [{ sessionId: "session 01", why: "turn" }] },
      { blocking: [{ why: "turn" }] },
      { last: { ...last, outcome: "deferred" } },
      { last: { ...last, extra: true } },
      { last: { ...last, text: "x".repeat(257) } },
      { last: { ...last, at: "yesterday" } },
      { last: { ...last, version: "../1" } },
      { settings: { ...settings, extra: true } },
      { settings: { ...settings, idleWaitMinutes: -1 } },
      { settings: { ...settings, idleWaitMinutes: 1.5 } },
      { settings: { ...settings, busyRestartMinutes: 1441 } },
      { settings: { ...settings, soakMinutes: 1441 } },
      { settings: { busyRestartMinutes: 30, idleWaitMinutes: 10 } },
      { waiting: { ...waiting, extra: true } },
      { waiting: { ...waiting, since: "tomorrow" } },
      { waiting: { since: waiting.since } },
      { blockingTotal: -1 },
      { blockingTotal: 1.5 },
      { idle: "yes" },
    ].forEach((patch) => {
      expect(
        nodeUpdateStatusResultSchema.safeParse({ ...waitingStatus, ...patch })
          .success,
      ).toBe(false);
    });
  });

  it("keeps every key present: a value the Node does not have is null, never absent", () => {
    (
      [
        "blocking",
        "blockingTotal",
        "idle",
        "last",
        "settings",
        "waiting",
      ] as const
    ).forEach((key) => {
      const { [key]: _dropped, ...rest } = idleStatus;
      expect(nodeUpdateStatusResultSchema.safeParse(rest).success).toBe(false);
    });
  });

  it("joins the local Node request and result unions, with no parameter", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.update.status",
        parameters: {},
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.update.status",
        parameters: { node: "node-a" },
      }).success,
    ).toBe(false);
    expect(localNodeSuccessResultSchema.safeParse(waitingStatus).success).toBe(
      true,
    );
  });

  it("is a plain read like the show: the CLI and a paired client call it, a coordinator has no tool", () => {
    const byMethod = new Map(
      NODE_UPDATE_FEATURE.operations.map((operation) => [
        operation.method,
        operation,
      ]),
    );
    const status = byMethod.get("node.update.status");
    expect(status?.policy).toEqual(byMethod.get("node.update.show")?.policy);
    expect(status?.primitives).toEqual(["read"]);
    expect(status?.projections).toMatchObject({
      agent: { access: "unsupported" },
      cli: true,
      coordinator: false,
      mobile: false,
      paired: true,
      voice: false,
    });
    expect(status?.sdk).toEqual({
      client: "local-node",
      operation: "showNodeUpdateStatus",
    });
  });
});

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

describe("node update apply contract", () => {
  it("names one Node to preview an update of, never a pattern or a path", () => {
    expect(
      nodeUpdateApplyPreviewParametersSchema.safeParse({
        commandId: "cmd-1",
        node: "node-a",
      }).success,
    ).toBe(true);
    ["*", "node-a/../b", "Node-A", "", "-a", "node-a,node-b"].forEach(
      (node) => {
        expect(
          nodeUpdateApplyPreviewParametersSchema.safeParse({
            commandId: "cmd-1",
            node,
          }).success,
        ).toBe(false);
      },
    );
  });

  it("carries the version to install from the preview into the confirmation", () => {
    expect(
      nodeUpdateApplyPreviewResultSchema.safeParse({
        ...applyConfirmation,
        method: "node.update.apply.preview",
      }).success,
    ).toBe(true);
    expect(
      nodeUpdateApplyConfirmParametersSchema.safeParse(applyConfirmation)
        .success,
    ).toBe(true);
    [
      { proof: "short" },
      { inputDigest: "sha256:abc" },
      { validUntil: "tomorrow" },
      { revision: "-1" },
      { from: "" },
      { to: "" },
      { to: undefined },
      { node: "node a" },
      { extra: true },
    ].forEach((patch) => {
      expect(
        nodeUpdateApplyConfirmParametersSchema.safeParse({
          ...applyConfirmation,
          ...patch,
        }).success,
      ).toBe(false);
    });
    expect(
      nodeUpdateApplyConfirmParametersSchema.safeParse(confirmation).success,
    ).toBe(false);
  });

  it("answers a confirmation with the versions it moves between and a receipt", () => {
    const result = {
      from: "0.1.0-b",
      method: "node.update.apply.confirm",
      node: "node-a",
      receiptId: "receipt-1",
      replayed: false,
      revision: "1",
      to: "0.1.0-c",
    };
    expect(nodeUpdateApplyConfirmResultSchema.safeParse(result).success).toBe(
      true,
    );
    expect(
      nodeUpdateApplyConfirmResultSchema.safeParse({ ...result, to: undefined })
        .success,
    ).toBe(false);
  });

  it("joins the local Node request and result unions", () => {
    [
      {
        method: "node.update.apply.preview",
        parameters: { commandId: "cmd-1", node: "node-a" },
      },
      { method: "node.update.apply.confirm", parameters: applyConfirmation },
    ].forEach((request) => {
      expect(localNodeRequestPayloadSchema.safeParse(request).success).toBe(
        true,
      );
    });
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.update.apply.confirm",
        parameters: confirmation,
      }).success,
    ).toBe(false);
    expect(
      localNodeSuccessResultSchema.safeParse({
        ...applyConfirmation,
        method: "node.update.apply.preview",
      }).success,
    ).toBe(true);
  });

  it("describes the pair like the rollback pair: a person confirms, a paired client may call it, the Desktop renderer previews it, no tool", () => {
    const byMethod = new Map(
      NODE_UPDATE_FEATURE.operations.map((operation) => [
        operation.method,
        operation,
      ]),
    );
    (["preview", "confirm"] as const).forEach((step) => {
      const apply = byMethod.get(`node.update.apply.${step}`);
      const rollback = byMethod.get(`node.update.rollback.${step}`);
      expect(apply?.policy).toEqual(rollback?.policy);
      expect(apply?.primitives).toEqual(rollback?.primitives);
      expect(apply?.projections).toMatchObject({
        agent: { access: "human-only" },
        cli: true,
        coordinator: false,
        desktop: step === "preview" ? "reviewed-renderer-local-node" : false,
        mobile: false,
        paired: true,
        voice: false,
      });
    });
    expect(byMethod.get("node.update.apply.confirm")?.policy).toMatchObject({
      confirmation: "trusted-client-required",
      receipt: "required",
      revisionGuard: true,
      risk: "consequential",
    });
  });
});
