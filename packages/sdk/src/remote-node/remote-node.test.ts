import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-02T00:00:00.000Z";
const later = "2026-10-02T00:00:30.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const target = { host: "node-a", profile: "default", root: "~/.maia" };
const install = {
  ...target,
  commandId: "command_01",
  keep: 3,
  name: "vps",
  nodeRuntime: "/stage/node",
  release: "/stage/maia-node.release.json",
};
const record = {
  createdAt: at,
  executors: [],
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
  target: { id: "vps", type: "remote_node" },
  updatedAt: at,
});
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
      path: `${record.root}/versions/0.1.0-abcdefabcdef/bin/maia`,
      sha256: "c".repeat(64),
    },
    executorChanges: [],
    executors: [],
    keep: 3,
    launcherPath: record.launcherPath,
    maiaVersion: "0.1.0",
    mode: "install",
    path: "/usr/bin:/bin",
    profile: "default",
    prune: { releases: [], runtimes: [] },
    releaseId: "0.1.0-abcdefabcdef",
    root: record.root,
    runtimeId: "node-abcdefabcdef",
    unitName: record.unitName,
    uploadBytes: 1,
  },
  planDigest: digest,
  proof,
  state: "ready",
};
const installed = {
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  method: "node.remote.install.confirm",
  node: record,
  receipt: receipt("node.remote.install.confirm"),
};
const removal = {
  commandId: "command_01",
  expectedRevision: "1",
  name: "vps",
  purge: false,
};
const removePreview = {
  ...removal,
  actorId: "actor_local_user",
  expiresAt: later,
  host: "node-a",
  inputDigest: digest,
  issuedAt: at,
  method: "node.remote.remove.preview",
  profile: "default",
  proof,
  root: record.root,
  unitName: record.unitName,
};
const removed = {
  ...installed,
  method: "node.remote.remove.confirm",
  node: { ...record, state: "removing" },
  receipt: receipt("node.remote.remove.confirm"),
};

const clientFor = (result: unknown, capture?: (payload: unknown) => void) =>
  createLocalNodeClient({
    request: (envelope) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_01",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });
const options = { messageId: "request_01" };
const invalidResponse = (error: unknown) =>
  error instanceof MaiaClientError && error.code === "invalid_response";

void test("remote Node SDK maps all five methods losslessly", () =>
  Effect.runPromise(
    Effect.asVoid(
      Effect.forEach(
        [
          {
            invoke: (client: ReturnType<typeof clientFor>) =>
              client.previewRemoteNodeInstall(install, options),
            method: "node.remote.install.preview",
            parameters: install,
            result: ready,
          },
          {
            invoke: (client: ReturnType<typeof clientFor>) =>
              client.confirmRemoteNodeInstall(
                { ...install, inputDigest: digest, planDigest: digest, proof },
                options,
              ),
            method: "node.remote.install.confirm",
            parameters: {
              ...install,
              inputDigest: digest,
              planDigest: digest,
              proof,
            },
            result: installed,
          },
          {
            invoke: (client: ReturnType<typeof clientFor>) =>
              client.listRemoteNodes({}, options),
            method: "node.remote.list",
            parameters: {},
            result: { method: "node.remote.list", nodes: [record] },
          },
          {
            invoke: (client: ReturnType<typeof clientFor>) =>
              client.previewRemoteNodeRemove(removal, options),
            method: "node.remote.remove.preview",
            parameters: removal,
            result: removePreview,
          },
          {
            invoke: (client: ReturnType<typeof clientFor>) =>
              client.confirmRemoteNodeRemove(
                { ...removal, inputDigest: digest, proof },
                options,
              ),
            method: "node.remote.remove.confirm",
            parameters: { ...removal, inputDigest: digest, proof },
            result: removed,
          },
        ],
        (entry) =>
          Effect.promise<unknown>(() =>
            entry.invoke(
              clientFor(entry.result, (payload) => {
                assert.deepEqual(payload, {
                  method: entry.method,
                  parameters: entry.parameters,
                });
              }),
            ),
          ).pipe(
            Effect.map((result) => {
              assert.deepEqual(result, entry.result);
            }),
          ),
      ),
    ),
  ));

void test("remote Node SDK rejects an answer for another command, Node or purge", () =>
  Effect.runPromise(
    Effect.asVoid(
      Effect.forEach(
        [
          () =>
            clientFor({ ...ready, name: "other" }).previewRemoteNodeInstall(
              install,
              options,
            ),
          () =>
            clientFor({
              ...ready,
              commandId: "other",
            }).previewRemoteNodeInstall(install, options),
          () =>
            clientFor({
              ...installed,
              node: { ...record, host: "elsewhere" },
            }).confirmRemoteNodeInstall(
              { ...install, inputDigest: digest, planDigest: digest, proof },
              options,
            ),
          () =>
            clientFor({
              ...removePreview,
              purge: true,
            }).previewRemoteNodeRemove(removal, options),
        ],
        (call) => Effect.promise(() => assert.rejects(call(), invalidResponse)),
      ),
    ),
  ));

const recordedUpdate = {
  name: "b",
  paused: false,
  reachedAt: later,
  state: "recorded",
  version: "0.1.0-canary.65",
  watching: "0.1.0-canary.65",
} as const;
const unknownUpdate = {
  reason: "The updater state file is invalid; repair or remove it.",
  state: "unknown",
} as const;

void test("remote Node SDK lists each Node with its update state and rejects a malformed one", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const result = {
        local: { update: unknownUpdate },
        method: "node.remote.list",
        nodes: [{ ...record, update: recordedUpdate }],
      };
      const listed = yield* Effect.promise(() =>
        clientFor(result).listRemoteNodes({}, options),
      );
      assert.deepEqual(listed, result);
      yield* Effect.forEach(
        [
          { ...record, update: { state: "recorded" } },
          { ...record, update: { ...unknownUpdate, version: "1" } },
          { ...record, update: { ...recordedUpdate, paused: "no" } },
        ],
        (node) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor({
                method: "node.remote.list",
                nodes: [node],
              }).listRemoteNodes({}, options),
              invalidResponse,
            ),
          ),
      );
    }),
  ));

const register = {
  commandId: "command_01",
  host: "lab-1",
  launcherPath: "/home/me/lab/1/bridge",
  name: "vps",
};
const registerPreview = {
  actorId: "actor_local_user",
  commandId: "command_01",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "node.remote.register.preview",
  name: "vps",
  plan: {
    host: "lab-1",
    instanceId: "instance_01",
    launcherPath: register.launcherPath,
    maiaVersion: "0.0.0",
    profile: "dev-lab-1",
  },
  planDigest: digest,
  proof,
};
const registerConfirm = {
  ...register,
  inputDigest: digest,
  planDigest: digest,
  proof,
};
const registeredNode = {
  createdAt: at,
  executors: [],
  host: "lab-1",
  launcherPath: register.launcherPath,
  maiaVersion: "0.0.0",
  name: "vps",
  origin: "registered",
  profile: "dev-lab-1",
  revision: "1",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  updatedAt: at,
};
const registered = {
  ...installed,
  method: "node.remote.register.confirm",
  node: registeredNode,
  receipt: receipt("node.remote.register.confirm"),
};

void test("remote Node SDK maps register losslessly and rejects an answer for another Node", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const payloads: unknown[] = [];
      const { launcherPath: _launcherPath, ...layout } = register;
      const preview = yield* Effect.promise(() =>
        clientFor(registerPreview, (payload) =>
          payloads.push(payload),
        ).previewRemoteNodeRegister(register, options),
      );
      // Without a launcher, the Node names the one install's layout resolves.
      const resolved = yield* Effect.promise(() =>
        clientFor(registerPreview).previewRemoteNodeRegister(layout, options),
      );
      const confirmed = yield* Effect.promise(() =>
        clientFor(registered, (payload) =>
          payloads.push(payload),
        ).confirmRemoteNodeRegister(registerConfirm, options),
      );
      assert.deepEqual(
        [preview, resolved, confirmed],
        [registerPreview, registerPreview, registered],
      );
      assert.deepEqual(payloads, [
        { method: "node.remote.register.preview", parameters: register },
        { method: "node.remote.register.confirm", parameters: registerConfirm },
      ]);
      const plan = registerPreview.plan;
      yield* Effect.forEach(
        [
          () =>
            clientFor({
              ...registerPreview,
              plan: { ...plan, launcherPath: "/home/me/lab/2/bridge" },
            }).previewRemoteNodeRegister(register, options),
          () =>
            clientFor({
              ...registerPreview,
              plan: { ...plan, host: "lab-2" },
            }).previewRemoteNodeRegister(layout, options),
          () =>
            clientFor(registerPreview).previewRemoteNodeRegister(
              { ...register, profile: "other" },
              options,
            ),
          () =>
            clientFor({
              ...registered,
              node: { ...record, state: "ready" },
            }).confirmRemoteNodeRegister(registerConfirm, options),
          () =>
            clientFor({
              ...registered,
              node: { ...registeredNode, host: "lab-2" },
            }).confirmRemoteNodeRegister(registerConfirm, options),
        ],
        (call) => Effect.promise(() => assert.rejects(call(), invalidResponse)),
      );
    }),
  ));
