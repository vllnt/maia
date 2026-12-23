import type { OwnerKindOf, VendorIntegration } from "./records/index.js";

export const canonicalPlanPayload = <TIntegration extends VendorIntegration>(
  integration: TIntegration,
  input: {
    readonly adapterVersion: string;
    readonly executableIdentity: {
      readonly device: string;
      readonly inode: string;
      readonly sizeBytes: string;
    };
    readonly executablePath: string;
    readonly executableSha256: string;
    readonly ownerKinds: readonly OwnerKindOf<TIntegration>[];
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  },
) => ({
  integration,
  target: {
    adapter: integration,
    adapterVersion: input.adapterVersion,
    executableIdentity: input.executableIdentity,
    executablePath: input.executablePath,
    executableSha256: input.executableSha256,
    ownerKinds: input.ownerKinds,
    sandboxPolicyRevision: input.sandboxPolicyRevision,
    vouchPolicyRevision: input.vouchPolicyRevision,
  },
});
