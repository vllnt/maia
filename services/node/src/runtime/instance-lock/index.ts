export { LocalConnectionDescriptor } from "./connection-descriptor.js";
export type {
  InstanceLockResource,
  InstanceMetadata,
  ProcessOwnedLockResource,
} from "./instance-lock.js";
export { acquireProcessOwnedLock, InstanceLock } from "./instance-lock.js";
export type { LocalCredentialResource } from "./local-credential.js";
export { LocalCredential, readLocalCredential } from "./local-credential.js";
export { issuePreviewProof } from "./preview-proof.js";
export type { ResolvedProfilePaths } from "./profile-paths.js";
export { ProfilePaths } from "./profile-paths.js";
