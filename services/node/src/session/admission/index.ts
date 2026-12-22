export { type HostPlacement, requireHostHeadroom } from "./gate.js";
export { makeHeadroom, makeSessionHeadroom } from "./headroom.js";
export {
  type ContributorRecord,
  contributorResources,
  HostHealthWindow,
  makeContributorWindow,
  readHostStatus,
  type SessionUsage,
} from "./health.js";
export {
  HostCapacity,
  type HostCapacityFacts,
  HostCapacityUnavailable,
  hostFactsOf,
} from "./host.js";
export type { MemoryCrossing, MemoryLevel } from "./thresholds/index.js";
