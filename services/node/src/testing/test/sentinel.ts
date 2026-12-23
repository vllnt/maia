// The restructure's test discovery sentinel: the test names
// scripts/dev/restructure/proof/sentinel.mjs looks for in a runner's output. The
// planted twin runs when MAIA_SENTINEL_PLANT is "1", and then fails.
export const sentinelRuns =
  "maia restructure sentinel runs from a nested test folder";
export const sentinelPlanted = "maia restructure sentinel fails when planted";
export const isPlanted = (): boolean => process.env.MAIA_SENTINEL_PLANT === "1";
