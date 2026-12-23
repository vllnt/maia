export {
  CANARY_2,
  FAKE_PNPM_VERSION,
  FAKE_TAGS,
  type FakeAssets,
  fakeAssets,
  fakeReleases,
  fakeSource,
  NIGHTLY_1,
  NIGHTLY_2,
  NIGHTLY_3,
  NIGHTLY_4,
  type SourceCalls,
} from "./assets.js";
export { fakePnpmScript, type PnpmBehavior } from "./pnpm.js";
export {
  databasePathOf,
  holdProfile,
  names,
  PROFILE,
  selectionOf,
  setVerdict,
} from "./profile.js";
export {
  platformLayer,
  runningInstallIn,
  spawnerLayer,
  spawnerProbing,
  spawnerWithoutProcessList,
  stopProcess,
} from "./spawners.js";
export { makeHome, type ReleaseWorld } from "./world.js";
