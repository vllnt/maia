import type { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";

import type {
  TeamWorkspaceBootstrapApplyParameters,
  TeamWorkspaceBootstrapPreviewParameters,
  TeamWorkspaceBootstrapPreviewResult,
} from "@maiaos/protocol";
import { Deferred, Effect, Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { makeTeamWorkspaceBootstrap } from "../application.js";
import type { ConfirmationRecord } from "../bootstrap/index.js";
import type { TeamWorkspaceStore } from "../database-operations.js";

import {
  makeBootstrapStore,
  openBootstrapDatabase,
  sequentialCrypto,
} from "./bootstrap-database.js";

export const EPOCH = "epoch_service";

export const previewParameters: TeamWorkspaceBootstrapPreviewParameters = {
  commandId: "command_service",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada Lovelace",
  schemaVersion: 1,
  workspaceName: "Analytical Engines",
};

export const applyParametersFor = (
  preview: TeamWorkspaceBootstrapPreviewResult,
): TeamWorkspaceBootstrapApplyParameters => ({
  ...previewParameters,
  commandId: preview.commandId,
  inputDigest: preview.inputDigest,
  previewId: preview.previewId,
});

export const confirmationFor = (
  preview: TeamWorkspaceBootstrapPreviewResult,
  overrides: Partial<ConfirmationRecord> = {},
): ConfirmationRecord => ({
  commandId: preview.commandId,
  inputDigest: preview.inputDigest,
  nodeEpoch: preview.nodeEpoch,
  previewId: preview.previewId,
  ...overrides,
});

export const sendConfirmation = (
  channel: PassThrough,
  record: ConfirmationRecord,
): void => {
  channel.end(
    JSON.stringify({
      commandId: record.commandId,
      inputDigest: record.inputDigest,
      nodeEpoch: record.nodeEpoch,
      previewId: record.previewId,
    }),
  );
};

export type ServiceHarnessOptions = {
  readonly database?: DatabaseSync;
  readonly withoutChannel?: true;
};

const makeAuthority = () => {
  const state = { captures: 0, changed: false, verifies: 0 };
  return {
    authority: {
      capture: Effect.sync(() => {
        state.captures += 1;
        return "evidence_service";
      }),
      verify: (_evidence: string) =>
        Effect.suspend(() => {
          state.verifies += 1;
          return state.changed
            ? Effect.fail(
                makeNodeRuntimeError(
                  "bootstrap_authority_unavailable",
                  "The profile ownership changed.",
                ),
              )
            : Effect.void;
        }),
    },
    state,
  };
};

const countStore = (
  store: TeamWorkspaceStore,
  entered: Deferred.Deferred<true>,
) => {
  const calls = { commit: 0 };
  return {
    calls,
    store: {
      ...store,
      commit: (input: Parameters<TeamWorkspaceStore["commit"]>[0]) =>
        Effect.suspend(() => {
          calls.commit += 1;
          return Deferred.succeed(entered, true).pipe(
            Effect.andThen(store.commit(input)),
          );
        }),
    } satisfies TeamWorkspaceStore,
  };
};

const makeInheritedChannel = () => {
  const channel = new PassThrough();
  const channelOpened = Deferred.makeUnsafe<true>();
  const opened = { count: 0 };
  return {
    channel,
    channelOpened,
    openChannel: () => {
      opened.count += 1;
      Deferred.doneUnsafe(channelOpened, Effect.succeed(true));
      return channel;
    },
    opened,
  };
};

export const startBootstrapService = (options: ServiceHarnessOptions = {}) =>
  Effect.gen(function* () {
    const database = options.database ?? openBootstrapDatabase();
    const gate = yield* Semaphore.make(1);
    const commitEntered = yield* Deferred.make<true>();
    const counted = countStore(
      yield* makeBootstrapStore(database, gate),
      commitEntered,
    );
    const authority = makeAuthority();
    const { openChannel, ...inherited } = makeInheritedChannel();
    const service = yield* makeTeamWorkspaceBootstrap({
      authority: authority.authority,
      epoch: EPOCH,
      ...(options.withoutChannel === undefined ? { openChannel } : {}),
      store: counted.store,
    }).pipe(
      Effect.provideService(SecureRandom.SecureRandom, sequentialCrypto()),
    );
    return {
      authority: authority.state,
      calls: counted.calls,
      commitEntered,
      database,
      gate,
      service,
      ...inherited,
    };
  });

export const codeOf = <TValue>(
  effect: Effect.Effect<TValue, NodeRuntimeError>,
) =>
  Effect.match(effect, {
    onFailure: (error) => error.code,
    onSuccess: () => "succeeded",
  });

export const channelClosed = (channel: PassThrough): Effect.Effect<void> =>
  Effect.callback((resume) => {
    if (channel.closed) {
      resume(Effect.void);
      return;
    }
    channel.once("close", () => {
      resume(Effect.void);
    });
  });
