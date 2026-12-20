export {
  type NativeProcessHostArtifactExpectation,
  type NativeProcessHostArtifactLease,
  openNativeProcessHostArtifact,
} from "./artifact.js";
export { verifyArtifactBinding } from "./binding.js";
export {
  currentNativeHostPlatform,
  hardContainmentTarget,
  type NativeHostPlatform,
  nativeHostPlatformFor,
  nativeHostPlatformForTarget,
} from "./platform.js";
export {
  embeddedNativeProcessHostDefines,
  type NativeProcessHostReleaseIdentity,
  readEmbeddedNativeProcessHostReleaseIdentity,
  validateNativeProcessHostReleaseIdentity,
} from "./release-identity.js";
