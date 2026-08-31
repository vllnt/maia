import { CODEX_INTEGRATION, type CodexOwnerKind } from "./types.js";

export const canonicalPlanPayload = (input: {
  readonly adapterVersion: string;
  readonly executableIdentity: {
    readonly device: string;
    readonly inode: string;
    readonly sizeBytes: string;
  };
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly ownerKinds: readonly CodexOwnerKind[];
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
}) => ({
  integration: CODEX_INTEGRATION,
  target: {
    adapter: CODEX_INTEGRATION,
    adapterVersion: input.adapterVersion,
    executableIdentity: input.executableIdentity,
    executablePath: input.executablePath,
    executableSha256: input.executableSha256,
    ownerKinds: input.ownerKinds,
    sandboxPolicyRevision: input.sandboxPolicyRevision,
    vouchPolicyRevision: input.vouchPolicyRevision,
  },
});
