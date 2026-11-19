export {
  makeNodeExecutorRegistry,
  spawnHarnessRegistrations,
} from "./node-registry.js";
export {
  declareCapabilities,
  type ExecutorCapabilities,
  type ExecutorRegistration,
  type ExecutorRegistry,
  type FallbackCapability,
  type FallbackPath,
  isVendorExecutor,
  makeExecutorRegistry,
  type VendorExecutorKind,
} from "./registry.js";
export { VENDOR_FACTS, type VendorFacts } from "./vendors.js";
