import type { DatabaseSync } from "node:sqlite";

import type { TeamWorkspaceBootstrapApplyResult } from "@maiaos/protocol";
import type { Effect, Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";

import type { ApplyRequest } from "./bootstrap/index.js";
import {
  commitBootstrap,
  type CommitInput,
  type Ownership,
  readBootstrapOwnership,
  replayBootstrap,
} from "./store.js";

export type TeamWorkspaceStore = {
  readonly commit: (
    input: Omit<CommitInput, "now"> & {
      readonly verifyAuthority: Effect.Effect<void, NodeRuntimeError>;
    },
  ) => Effect.Effect<TeamWorkspaceBootstrapApplyResult, NodeRuntimeError>;
  readonly ownership: Effect.Effect<Ownership, NodeRuntimeError>;
  readonly replay: (
    request: ApplyRequest,
  ) => Effect.Effect<
    TeamWorkspaceBootstrapApplyResult | undefined,
    NodeRuntimeError
  >;
};

export type TeamWorkspaceDatabaseOperations = {
  readonly teamWorkspace: TeamWorkspaceStore;
};

export const makeTeamWorkspaceDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): TeamWorkspaceDatabaseOperations => ({
  teamWorkspace: {
    commit: ({ verifyAuthority, ...input }) =>
      wrapStoreWriteAtLock(semaphore, verifyAuthority, (now) =>
        commitBootstrap(database, { ...input, now }),
      ),
    ownership: wrapStoreRead(() => readBootstrapOwnership(database)),
    replay: (input) => wrapStoreRead(() => replayBootstrap(database, input)),
  },
});
