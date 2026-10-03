import { it } from "@effect/vitest";
import type { RemoteNodeInstallPlan } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { openPortLeaseDatabase } from "../../testing/port-lease-database.js";

import {
  type InstallConfirmRequest,
  type InstallInput,
  installInputDigest,
} from "./contract.js";
import { makeRemoteNodeStore } from "./store.js";

const ACTOR = "actor_local_user";
const PLAN_DIGEST = `sha256:${"c".repeat(64)}`;

const plan: RemoteNodeInstallPlan = {
  cli: {
    path: "/home/u/.maia/versions/0.1.0-abcdefabcdef/bin/maia",
    sha256: "c".repeat(64),
  },
  executorChanges: [],
  executors: [
    {
      executor: "codex-cli",
      reason: "not found",
      source: "discovered",
      state: "unavailable",
    },
  ],
  keep: 3,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0",
  mode: "install",
  path: "/home/u/.maia/runtime/node-a/bin:/usr/local/bin:/usr/bin:/bin",
  profile: "default",
  prune: { releases: [], runtimes: [] },
  releaseId: "0.1.0-abcdefabcdef",
  root: "/home/u/.maia",
  runtimeId: "node-abcdefabcdef",
  unitName: "maia-node-default.service",
  uploadBytes: 10,
};

const input = (commandId: string, name = "vps"): InstallInput => ({
  commandId,
  host: "vps-master",
  keep: 3,
  name,
  nodeRuntime: "/stage/node",
  profile: "default",
  release: "/stage/maia-node.release.json",
  root: "~/.maia",
});

const makeStore = () =>
  Effect.map(Semaphore.make(1), (semaphore) =>
    makeRemoteNodeStore({ database: openPortLeaseDatabase(), semaphore }),
  );

type Store = Effect.Success<ReturnType<typeof makeStore>>;

const preview = (store: Store, parameters: InstallInput, actorId = ACTOR) =>
  store.issueInstallPreview({
    actorId,
    commandId: parameters.commandId,
    host: parameters.host,
    inputDigestFor: (expectedRevision) =>
      installInputDigest({
        actorId,
        expectedRevision,
        parameters,
        planDigest: PLAN_DIGEST,
      }),
    name: parameters.name,
    plan: { ...plan, root: plan.root },
  });

const confirmation = (
  parameters: InstallInput,
  issued: { readonly inputDigest: string; readonly proof: string },
  patch: Partial<InstallConfirmRequest["parameters"]> = {},
): InstallConfirmRequest => ({
  method: "node.remote.install.confirm",
  parameters: {
    ...parameters,
    inputDigest: issued.inputDigest,
    planDigest: PLAN_DIGEST,
    proof: issued.proof,
    ...patch,
  },
});

const failureCode = <TValue, TError extends { readonly code: string }>(
  effect: Effect.Effect<TValue, TError>,
) => Effect.map(Effect.flip(effect), (error) => error.code);

describe("remote Node registry", () => {
  it.effect("records a confirmed install once and replays its receipt", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const parameters = input("command_install_1");
      const issued = yield* preview(store, parameters);
      const request = confirmation(parameters, issued);
      const first = yield* store.confirmInstall({ actorId: ACTOR, request });
      expect(first.delivery).toBe("new");
      expect(first.node).toMatchObject({
        host: "vps-master",
        name: "vps",
        revision: "1",
        root: "/home/u/.maia",
        state: "installing",
      });
      expect(first.receipt).toMatchObject({
        aggregateRevision: "1",
        method: "node.remote.install.confirm",
        target: { id: "vps", type: "remote_node" },
      });
      const again = yield* store.confirmInstall({ actorId: ACTOR, request });
      expect(again.delivery).toBe("duplicate");
      expect(again.receipt.receiptId).toBe(first.receipt.receiptId);
    }),
  );

  it.effect(
    "binds the confirmation to the plan digest, actor, command and expiry",
    () =>
      Effect.gen(function* () {
        const store = yield* makeStore();
        const parameters = input("command_install_2");
        const issued = yield* preview(store, parameters);
        const changed = [
          confirmation(parameters, issued, {
            planDigest: `sha256:${"d".repeat(64)}`,
          }),
          confirmation(parameters, issued, { keep: 4 }),
          confirmation(parameters, issued, { codexBin: "/opt/codex" }),
          confirmation(parameters, issued, { commandId: "command_other" }),
          confirmation(parameters, issued, { proof: "q".repeat(43) }),
        ];
        const codes = yield* Effect.forEach(changed, (request) =>
          failureCode(store.confirmInstall({ actorId: ACTOR, request })),
        );
        expect(codes).toEqual(
          Array.from({ length: 5 }, () => "storage_conflict"),
        );
        expect(
          yield* failureCode(
            store.confirmInstall({
              actorId: "actor_other",
              request: confirmation(parameters, issued),
            }),
          ),
        ).toBe("storage_conflict");
        yield* TestClock.adjust("121 seconds");
        expect(
          yield* failureCode(
            store.confirmInstall({
              actorId: ACTOR,
              request: confirmation(parameters, issued),
            }),
          ),
        ).toBe("storage_conflict");
        expect(yield* store.read("vps")).toBeUndefined();
      }),
  );

  it.effect(
    "keeps one job per Node and one name per host, root and profile",
    () =>
      Effect.gen(function* () {
        const store = yield* makeStore();
        const parameters = input("command_install_3");
        const issued = yield* preview(store, parameters);
        yield* store.confirmInstall({
          actorId: ACTOR,
          request: confirmation(parameters, issued),
        });
        expect(
          yield* failureCode(preview(store, input("command_install_4"))),
        ).toBe("storage_conflict");
        expect(
          yield* failureCode(
            preview(store, input("command_install_5", "other")),
          ),
        ).toBe("storage_conflict");
        yield* store.finishJob({
          commandId: "command_unrelated",
          name: "vps",
          outcome: { patch: {}, state: "ready" },
        });
        expect((yield* store.read("vps"))?.state).toBe("installing");
        yield* store.finishJob({
          commandId: "command_install_3",
          name: "vps",
          outcome: {
            patch: { installedAt: "2026-10-02T00:00:00.000Z" },
            state: "ready",
          },
        });
        expect(yield* store.read("vps")).toMatchObject({
          installedAt: "2026-10-02T00:00:00.000Z",
          revision: "2",
          state: "ready",
        });
      }),
  );

  it.effect("removes at the previewed revision and keeps the record", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const parameters = input("command_install_6");
      const issued = yield* preview(store, parameters);
      yield* store.confirmInstall({
        actorId: ACTOR,
        request: confirmation(parameters, issued),
      });
      yield* store.finishJob({
        commandId: "command_install_6",
        name: "vps",
        outcome: { patch: {}, state: "ready" },
      });
      const removal = {
        commandId: "command_remove_1",
        expectedRevision: "1",
        name: "vps",
        purge: true,
      };
      expect(
        yield* failureCode(
          store.issueRemovePreview({
            actorId: ACTOR,
            request: {
              method: "node.remote.remove.preview",
              parameters: removal,
            },
          }),
        ),
      ).toBe("storage_conflict");
      const { issued: removeIssued } = yield* store.issueRemovePreview({
        actorId: ACTOR,
        request: {
          method: "node.remote.remove.preview",
          parameters: { ...removal, expectedRevision: "2" },
        },
      });
      const confirmRemove = (purge: boolean) =>
        store.confirmRemove({
          actorId: ACTOR,
          request: {
            method: "node.remote.remove.confirm",
            parameters: {
              ...removal,
              expectedRevision: "2",
              inputDigest: removeIssued.inputDigest,
              proof: removeIssued.proof,
              purge,
            },
          },
        });
      expect(yield* failureCode(confirmRemove(false))).toBe("storage_conflict");
      const removing = yield* confirmRemove(true);
      expect(removing.node.state).toBe("removing");
      yield* store.finishJob({
        commandId: "command_remove_1",
        name: "vps",
        outcome: { patch: { remaining: ["auth.json"] }, state: "removed" },
      });
      expect(yield* store.list(false)).toEqual([]);
      expect((yield* store.list(true))[0]).toMatchObject({
        remaining: ["auth.json"],
        revision: "4",
        state: "removed",
      });
    }),
  );

  it.effect("ends a job a restart cut short as failed", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const parameters = input("command_install_7");
      const issued = yield* preview(store, parameters);
      yield* store.confirmInstall({
        actorId: ACTOR,
        request: confirmation(parameters, issued),
      });
      yield* store.interruptJobs;
      expect(yield* store.read("vps")).toMatchObject({
        error: { code: "interrupted" },
        state: "install_failed",
      });
    }),
  );
});
