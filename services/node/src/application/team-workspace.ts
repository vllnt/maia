import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect } from "effect";

import {
  readLocalCredential,
  type ResolvedProfilePaths,
} from "../runtime/index.js";
import {
  makeOwnerAuthority,
  makeTeamWorkspaceBootstrap,
  openInheritedChannel,
  type TeamWorkspaceStore,
} from "../team-workspace/index.js";

export type TeamWorkspaceComposition = {
  readonly bootstrapChannel: boolean;
  readonly epoch: string;
  readonly paths: Pick<
    ResolvedProfilePaths,
    | "connectionDescriptorPath"
    | "credentialPath"
    | "profile"
    | "runtimeDirectory"
  >;
  readonly store: TeamWorkspaceStore;
  readonly token: string;
};

export const acquireTeamWorkspaceBootstrap = (
  input: TeamWorkspaceComposition,
) =>
  makeTeamWorkspaceBootstrap({
    authority: makeOwnerAuthority({
      credentialPath: input.paths.credentialPath,
      descriptorPath: input.paths.connectionDescriptorPath,
      epoch: input.epoch,
      profile: input.paths.profile,
      readCredential: readLocalCredential(input.paths.credentialPath),
      runtimeDirectory: input.paths.runtimeDirectory,
      token: input.token,
    }),
    epoch: input.epoch,
    ...(input.bootstrapChannel ? { openChannel: openInheritedChannel } : {}),
    store: input.store,
  }).pipe(Effect.provide(NodeCrypto.layer));
