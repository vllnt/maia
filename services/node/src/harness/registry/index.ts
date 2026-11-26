export {
  makeNodeExecutorRegistry,
  spawnHarnessRegistrations,
} from "./node-registry.js";
export {
  commandsAt,
  declareCapabilities,
  declaredCommands,
  type ExecutorCapabilities,
  type ExecutorCommands,
  type ExecutorRegistration,
  type ExecutorRegistry,
  type FallbackCapability,
  type FallbackPath,
  isVendorExecutor,
  makeExecutorRegistry,
  refusedCommandMessage,
  type VendorExecutorKind,
} from "./registry.js";
export { VENDOR_FACTS, type VendorFacts } from "./vendors.js";
