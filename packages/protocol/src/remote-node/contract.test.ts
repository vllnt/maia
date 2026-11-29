import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import { receiptListParametersSchema } from "../local-node/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  BRIDGE_PROTOCOL,
  bridgeClientFrameSchema,
  bridgeRequestFrameSchema,
  bridgeServerFrameSchema,
  MAX_BRIDGE_IN_FLIGHT,
  MAX_BRIDGE_STREAMS,
  REMOTE_NODE_AGGREGATE_TYPE,
  remoteNodeInstallConfirmParametersSchema,
  remoteNodeInstallConfirmResultSchema,
  remoteNodeInstallPreviewParametersSchema,
  remoteNodeInstallPreviewResultSchema,
  remoteNodeListResultSchema,
  remoteNodeRecordSchema,
  remoteNodeRegisterConfirmParametersSchema,
  remoteNodeRegisterConfirmResultSchema,
  remoteNodeRegisterPreviewParametersSchema,
  remoteNodeRegisterPreviewResultSchema,
  remoteNodeRemoveConfirmResultSchema,
  remoteNodeRemovePreviewParametersSchema,
  remoteNodeRemovePreviewResultSchema,
} from "./contract.js";

const at = "2026-10-02T00:00:00.000Z";
const later = "2026-10-02T00:00:30.000Z";
const sha = "a".repeat(64);
const digest = `sha256:${"b".repeat(64)}`;
const target = { host: "node-a", profile: "default", root: "~/.maia" };
const install = {
  ...target,
  commandId: "command_01",
  keep: 3,
  name: "vps",
  nodeRuntime: "/Users/me/linux x64/node",
  release: "/Users/me/stage/maia-node.release.json",
};
const executor = {
  executor: "codex-cli",
  interpreter: {
    path: "/home/me/.nvm/versions/node/v22/bin/node",
    sha256: sha,
  },
  path: "/home/me/.nvm/versions/node/v22/bin/codex",
  realPath: "/home/me/.nvm/versions/node/v22/lib/codex/bin/codex.js",
  sha256: sha,
  source: "discovered",
  state: "available",
} as const;
const facts = {
  arch: "x86_64",
  distro: "Ubuntu 25.10",
  home: "/home/me",
  kernel: "6.17.0",
  landlockAbi: 7,
  linger: "yes",
  os: "Linux",
  root: "/home/me/.maia",
  rootState: "absent",
  systemdVersion: 257,
  user: "me",
} as const;
const record = {
  createdAt: at,
  executors: [executor],
  host: "node-a",
  launcherPath: "/home/me/.maia/profiles/default/bridge",
  name: "vps",
  profile: "default",
  revision: "1",
  root: "/home/me/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "installing",
  unitName: "maia-node-default.service",
  updatedAt: at,
} as const;
const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "vps", type: REMOTE_NODE_AGGREGATE_TYPE },
  updatedAt: at,
});

/** A Node list answer that carries `update` on this machine's Node and on one listed Node. */
const listedWith = (update: unknown) => ({
  local: { update },
  method: "node.remote.list",
  nodes: [{ ...record, update }],
});

/** Whether a request frame with this `principal` decodes. */
const markedFrame = (principal: unknown): boolean =>
  bridgeRequestFrameSchema.safeParse({
    envelope: { messageId: "m1" },
    principal,
    type: "request",
  }).success;

describe("remote Node operations", () => {
  it("registers seven operations, the previews and confirmations human-only", () => {
    expect(
      MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
        method.startsWith("node.remote."),
      )
        .map(({ method, projections }) => [method, projections.agent.access])
        .toSorted(),
    ).toEqual([
      ["node.remote.install.confirm", "human-only"],
      ["node.remote.install.preview", "human-only"],
      ["node.remote.list", "unsupported"],
      ["node.remote.register.confirm", "human-only"],
      ["node.remote.register.preview", "human-only"],
      ["node.remote.remove.confirm", "human-only"],
      ["node.remote.remove.preview", "human-only"],
    ]);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 1,
        method: "node.remote.install.confirm",
      }).success,
    ).toBe(true);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 1,
        method: "node.remote.register.confirm",
      }).success,
    ).toBe(true);
  });

  it("accepts a plain target and refuses option-like or escaping values", () => {
    expect(
      remoteNodeInstallPreviewParametersSchema.safeParse(install).success,
    ).toBe(true);
    expect(
      [
        { ...install, host: "-oProxyCommand=sh" },
        { ...install, host: "node a" },
        { ...install, host: "vps;id" },
        { ...install, root: "~/../etc" },
        { ...install, root: "relative/root" },
        { ...install, root: "/home/me/$(id)" },
        { ...install, profile: "-x" },
        { ...install, codexBin: "/home/me/../bin/codex" },
        { ...install, codexBin: "bin/codex" },
        { ...install, claudeBin: "/home/me/my claude" },
        { ...install, waitMs: 4001 },
      ].filter(
        (bad) =>
          remoteNodeInstallPreviewParametersSchema.safeParse(bad).success,
      ),
    ).toEqual([]);
  });

  it("binds a preview to every install input and the plan digest", () => {
    expect(
      remoteNodeInstallPreviewParametersSchema.safeParse(install).success,
    ).toBe(true);
    expect(
      [
        { ...install, name: "Vps" },
        { ...install, name: "-vps" },
        { ...install, keep: 1 },
        { ...install, keep: 9 },
        { ...install, release: "relative.json" },
        { ...install, nodeRuntime: "/tmp/\nnode" },
      ].filter(
        (bad) =>
          remoteNodeInstallPreviewParametersSchema.safeParse(bad).success,
      ),
    ).toEqual([]);
    const { release: _release, ...byDefault } = install;
    expect(
      remoteNodeInstallPreviewParametersSchema.safeParse(byDefault).success,
    ).toBe(true);
    const confirm = { ...install, inputDigest: digest, planDigest: digest };
    expect(
      remoteNodeInstallConfirmParametersSchema.safeParse(confirm).success,
    ).toBe(false);
    expect(
      remoteNodeInstallConfirmParametersSchema.safeParse({
        ...confirm,
        proof: "p".repeat(43),
      }).success,
    ).toBe(true);
    expect(
      remoteNodeInstallConfirmParametersSchema.safeParse({
        ...byDefault,
        inputDigest: digest,
        planDigest: digest,
        proof: "p".repeat(43),
      }).success,
    ).toBe(true);
  });

  it("reads probing, blocked and ready answers", () => {
    expect(
      remoteNodeInstallPreviewResultSchema.safeParse({
        commandId: "command_01",
        method: "node.remote.install.preview",
        state: "probing",
      }).success,
    ).toBe(true);
    expect(
      remoteNodeInstallPreviewResultSchema.safeParse({
        blockers: [{ code: "linger_disabled", message: "Lingering is off." }],
        commandId: "command_01",
        facts,
        method: "node.remote.install.preview",
        state: "blocked",
      }).success,
    ).toBe(true);
    expect(
      remoteNodeInstallPreviewResultSchema.safeParse({
        blockers: [],
        commandId: "command_01",
        facts,
        method: "node.remote.install.preview",
        state: "blocked",
      }).success,
    ).toBe(false);
    const ready = {
      actorId: "actor_local_user",
      commandId: "command_01",
      expiresAt: later,
      inputDigest: digest,
      issuedAt: at,
      method: "node.remote.install.preview",
      name: "vps",
      plan: {
        cli: {
          path: "/home/me/.maia/versions/0.1.0-abcdefabcdef/bin/maia",
          sha256: "c".repeat(64),
        },
        executorChanges: [],
        executors: [executor],
        keep: 3,
        launcherPath: record.launcherPath,
        maiaVersion: "0.1.0",
        mode: "install",
        path: "/home/me/.nvm/versions/node/v22/bin:/usr/bin:/bin",
        profile: "default",
        prune: { releases: [], runtimes: [] },
        releaseId: "0.1.0-abcdefabcdef",
        root: "/home/me/.maia",
        runtimeId: "node-abcdefabcdef",
        unitName: "maia-node-default.service",
        uploadBytes: 1024,
      },
      planDigest: digest,
      proof: "p".repeat(43),
      state: "ready",
    };
    expect(remoteNodeInstallPreviewResultSchema.safeParse(ready).success).toBe(
      true,
    );
    expect(
      remoteNodeInstallPreviewResultSchema.safeParse({
        ...ready,
        expiresAt: at,
      }).success,
    ).toBe(false);
    expect(localNodeSuccessResultSchema.safeParse(ready).success).toBe(true);
  });

  it("ties each confirmation receipt to its command and Node", () => {
    const confirmed = {
      actorId: "actor_local_user",
      commandId: "command_01",
      delivery: "new",
      inputDigest: digest,
      method: "node.remote.install.confirm",
      node: record,
      receipt: receipt("node.remote.install.confirm"),
    };
    expect(
      remoteNodeInstallConfirmResultSchema.safeParse(confirmed).success,
    ).toBe(true);
    expect(
      remoteNodeInstallConfirmResultSchema.safeParse({
        ...confirmed,
        node: { ...record, name: "other" },
      }).success,
    ).toBe(false);
    expect(
      remoteNodeRemoveConfirmResultSchema.safeParse({
        ...confirmed,
        method: "node.remote.remove.confirm",
        node: { ...record, remaining: ["auth.json"], state: "removed" },
        receipt: receipt("node.remote.remove.confirm"),
      }).success,
    ).toBe(true);
  });

  it("lists unique Nodes and previews a purge explicitly", () => {
    expect(
      remoteNodeListResultSchema.safeParse({
        method: "node.remote.list",
        nodes: [record, record],
      }).success,
    ).toBe(false);
    const remove = {
      commandId: "command_02",
      expectedRevision: "1",
      name: "vps",
      purge: true,
    };
    expect(
      remoteNodeRemovePreviewParametersSchema.safeParse(remove).success,
    ).toBe(true);
    expect(
      remoteNodeRemovePreviewParametersSchema.safeParse({
        ...remove,
        purge: undefined,
      }).success,
    ).toBe(false);
    expect(
      remoteNodeRemovePreviewResultSchema.safeParse({
        ...remove,
        actorId: "actor_local_user",
        expiresAt: later,
        host: "node-a",
        inputDigest: digest,
        issuedAt: at,
        method: "node.remote.remove.preview",
        profile: "default",
        proof: "p".repeat(43),
        root: "/home/me/.maia",
        unitName: "maia-node-default.service",
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.remote.list",
        parameters: {},
      }).success,
    ).toBe(true);
  });

  it("carries the updater's state beside each listed Node and this machine's own", () => {
    const recorded = {
      installing: "0.1.0-canary.66",
      name: "node-a",
      paused: true,
      pauseReason: "release freeze",
      reachedAt: at,
      state: "recorded",
      version: "0.1.0-canary.65",
    };
    const unknown = {
      reason: "The updater state is invalid.",
      state: "unknown",
    };
    const valid = [recorded, unknown];
    expect(
      valid.map(
        (update) =>
          remoteNodeListResultSchema.safeParse(listedWith(update)).success,
      ),
    ).toEqual([true, true]);
    expect(
      valid.map(
        (update) =>
          localNodeSuccessResultSchema.safeParse(listedWith(update)).success,
      ),
    ).toEqual([true, true]);
    const invalid = [
      { ...recorded, extra: true },
      { ...recorded, paused: undefined },
      { ...recorded, state: "unknown" },
      { ...recorded, version: "not a version" },
      { ...recorded, name: "Bad Name" },
      { reason: "x", state: "recorded" },
      { state: "unknown" },
      { ...unknown, version: "0.1.0-canary.65" },
    ];
    expect(
      invalid.map(
        (update) =>
          remoteNodeListResultSchema.safeParse(listedWith(update)).success,
      ),
    ).toEqual(invalid.map(() => false));
  });

  it("lists Nodes from a Node that sends no update state", () => {
    expect(
      remoteNodeListResultSchema.safeParse({
        method: "node.remote.list",
        nodes: [record],
      }).success,
    ).toBe(true);
    expect(
      remoteNodeListResultSchema.safeParse({
        local: { name: "local" },
        method: "node.remote.list",
        nodes: [],
      }).success,
    ).toBe(false);
  });
});

describe("registering a running Node", () => {
  const register = {
    commandId: "command_03",
    host: "lab-1",
    launcherPath: "/home/me/lab/1/bridge",
    name: "lab-1",
  };
  const plan = {
    host: "lab-1",
    instanceId: "instance_0123456789abcdef",
    launcherPath: register.launcherPath,
    maiaVersion: "0.0.0",
    profile: "dev-lab-1",
  };
  const registered = {
    createdAt: at,
    executors: [],
    host: "lab-1",
    launcherPath: register.launcherPath,
    maiaVersion: "0.0.0",
    name: "lab-1",
    origin: "registered",
    profile: "dev-lab-1",
    revision: "1",
    schemaVersion: "maia.remote-node/v1",
    state: "ready",
    updatedAt: at,
  } as const;

  it("takes an optional plain launcher path and refuses an escaping or relative one", () => {
    const { launcherPath: _launcherPath, ...layout } = register;
    expect(
      [register, layout, { ...register, profile: "dev-lab-1" }].map(
        (good) =>
          remoteNodeRegisterPreviewParametersSchema.safeParse(good).success,
      ),
    ).toEqual([true, true, true]);
    expect(
      [
        { ...register, launcherPath: "relative/bridge" },
        { ...register, launcherPath: "/home/me/../bridge" },
        { ...register, launcherPath: "/home/me/my bridge" },
        { ...register, launcherPath: "/home/me/$(id)" },
        { ...register, launcherPath: "~/.maia/profiles/default/bridge" },
        { ...register, host: "-oProxyCommand=sh" },
        { ...register, profile: "-x" },
        { ...register, root: "~/.maia" },
      ].filter(
        (bad) =>
          remoteNodeRegisterPreviewParametersSchema.safeParse(bad).success,
      ),
    ).toEqual([]);
    const confirm = { ...register, inputDigest: digest, planDigest: digest };
    expect(
      [confirm, { ...confirm, proof: "p".repeat(43) }].map(
        (value) =>
          remoteNodeRegisterConfirmParametersSchema.safeParse(value).success,
      ),
    ).toEqual([false, true]);
  });

  it("previews what it records and ties the receipt to the Node", () => {
    const preview = {
      actorId: "actor_local_user",
      commandId: "command_03",
      expiresAt: later,
      inputDigest: digest,
      issuedAt: at,
      method: "node.remote.register.preview",
      name: "lab-1",
      plan,
      planDigest: digest,
      proof: "p".repeat(43),
    };
    expect(
      [
        preview,
        { ...preview, expiresAt: at },
        { ...preview, plan: { ...plan, root: "/home/me/.maia" } },
      ].map(
        (value) =>
          remoteNodeRegisterPreviewResultSchema.safeParse(value).success,
      ),
    ).toEqual([true, false, false]);
    expect(localNodeSuccessResultSchema.safeParse(preview).success).toBe(true);
    const confirmed = {
      actorId: "actor_local_user",
      commandId: "command_01",
      delivery: "new",
      inputDigest: digest,
      method: "node.remote.register.confirm",
      node: { ...registered, name: "vps" },
      receipt: receipt("node.remote.register.confirm"),
    };
    expect(
      [
        confirmed,
        { ...confirmed, receipt: receipt("node.remote.install.confirm") },
      ].map(
        (value) =>
          remoteNodeRegisterConfirmResultSchema.safeParse(value).success,
      ),
    ).toEqual([true, false]);
  });

  it("records a registered Node without a root or unit, and an installed one with both", () => {
    expect(
      [
        registered,
        record,
        { ...record, origin: "installed" },
        { ...registered, root: "/home/me/.maia" },
        { ...registered, unitName: "maia-node-default.service" },
        { ...record, origin: "registered" },
        { ...record, root: undefined },
        { ...registered, origin: undefined },
      ].map((value) => remoteNodeRecordSchema.safeParse(value).success),
    ).toEqual([true, true, false, false, false, false, false, false]);
  });
});

describe("SSH stdio bridge frames", () => {
  it("reads every server frame and refuses an envelope without its identifier", () => {
    expect(
      bridgeServerFrameSchema.safeParse({
        protocol: BRIDGE_PROTOCOL,
        status: { pid: 1 },
        type: "ready",
        version: "0.1.0",
      }).success,
    ).toBe(true);
    expect(
      bridgeServerFrameSchema.safeParse({
        envelope: { correlationId: "m1" },
        type: "response",
      }).success,
    ).toBe(true);
    expect(
      bridgeServerFrameSchema.safeParse({
        envelope: {},
        type: "response",
      }).success,
    ).toBe(false);
    expect(
      bridgeServerFrameSchema.safeParse({
        code: "Not-A-Code",
        message: "x",
        messageId: "m1",
        type: "failure",
      }).success,
    ).toBe(false);
    expect(
      bridgeRequestFrameSchema.safeParse({
        envelope: { messageId: "m1" },
        type: "request",
      }).success,
    ).toBe(true);
    expect(
      bridgeRequestFrameSchema.safeParse({
        envelope: { messageId: "" },
        type: "request",
      }).success,
    ).toBe(false);
  });

  it("marks a request as the coordinator's and nothing else", () => {
    expect(
      ["coordinator", "operator", "session", ""].map((principal) =>
        markedFrame(principal),
      ),
    ).toEqual([true, false, false, false]);
    // An unknown field fails too: that is how a bridge built before the mark refuses it.
    expect(
      bridgeRequestFrameSchema.safeParse({
        envelope: { messageId: "m1" },
        headers: { principal: "operator" },
        type: "request",
      }).success,
    ).toBe(false);
  });

  it("keeps ready as it was, so a bridge that streams still greets an older client", () => {
    const ready = {
      protocol: BRIDGE_PROTOCOL,
      status: { pid: 1 },
      type: "ready",
      version: "0.1.0",
    };
    // Streams add no field to ready: a client learns a bridge cannot stream when it asks.
    expect(
      [ready, { ...ready, streams: ["session.attach"] }].map(
        (frame) => bridgeServerFrameSchema.safeParse(frame).success,
      ),
    ).toEqual([true, false]);
  });

  it("reads subscribe and unsubscribe from a client, and no other stream frame", () => {
    const subscribe = {
      envelope: { messageId: "s1", operationId: "session.attach" },
      type: "subscribe",
    };
    expect(
      [
        subscribe,
        { ...subscribe, principal: "coordinator" },
        { ...subscribe, principal: "operator" },
        { ...subscribe, envelope: { operationId: "session.attach" } },
        { messageId: "s1", type: "unsubscribe" },
        { messageId: "", type: "unsubscribe" },
        { messageId: "s1", reason: "lost", type: "end" },
        { ...subscribe, extra: true },
      ].map((frame) => bridgeClientFrameSchema.safeParse(frame).success),
    ).toEqual([true, true, false, false, true, false, false, false]);
    // A request still reads as a client frame, and a stream frame is no request.
    expect(
      bridgeClientFrameSchema.safeParse({
        envelope: { messageId: "m1" },
        type: "request",
      }).success,
    ).toBe(true);
    expect(bridgeRequestFrameSchema.safeParse(subscribe).success).toBe(false);
  });

  it("carries one Node frame per item and ends a stream for a stated reason", () => {
    const item = {
      frame: { correlationId: "s1", kind: "synchronized" },
      messageId: "s1",
      type: "item",
    };
    expect(
      [
        item,
        { ...item, frame: "text" },
        { ...item, messageId: "" },
        { messageId: "s1", reason: "completed", type: "end" },
        { messageId: "s1", reason: "unsubscribed", type: "end" },
        { messageId: "s1", reason: "lost", type: "end" },
        { code: "saturated", messageId: "s1", reason: "failure", type: "end" },
        { messageId: "s1", reason: "failure", type: "end" },
        { code: "saturated", messageId: "s1", reason: "lost", type: "end" },
        { code: "Bad Code", messageId: "s1", reason: "failure", type: "end" },
        { messageId: "s1", reason: "gone", type: "end" },
      ].map((frame) => bridgeServerFrameSchema.safeParse(frame).success),
    ).toEqual([
      true,
      false,
      false,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it("keeps ready, request and response frames as they were for an older reader", () => {
    // Streams add frames after a client sends `subscribe`; ready stays as older readers know it.
    expect(
      bridgeRequestFrameSchema.safeParse({
        envelope: { messageId: "m1" },
        type: "request",
      }).success,
    ).toBe(true);
    expect(MAX_BRIDGE_STREAMS).toBe(4);
    expect(MAX_BRIDGE_STREAMS).toBeLessThan(MAX_BRIDGE_IN_FLIGHT);
  });

  it.each([
    ["a local build", "0.0.0", true],
    ["a stable number", "0.1.0", true],
    ["a nightly", "0.1.0-nightly.20261023.14", true],
    ["a canary", "0.1.0-canary.2", true],
    ["a label no pipeline adds", "0.1.0-SECRET.1", false],
    ["a canary with a label", "0.1.0-canary.SECRET", false],
    ["a nightly without its sequence", "0.1.0-nightly.20261023", false],
    ["text with a line break", "0.1.0\nSECRET", false],
    ["an empty version", "", false],
  ])("greets with a version Maia builds: %s", (_label, version, accepted) => {
    expect(
      bridgeServerFrameSchema.safeParse({
        protocol: BRIDGE_PROTOCOL,
        status: { pid: 1 },
        type: "ready",
        version,
      }).success,
    ).toBe(accepted);
  });
});
