const provider = () => import("../index.js");

/** Reading model-provider pools. */
const PROVIDER_LEAVES = [
  [
    "provider pool list",
    1,
    "provider.pool.list",
    "List model-provider pools.",
    { run: [provider, "runProviderPoolList"] },
  ],
] as const;

/** Model providers and their pools. */
export const PROVIDER_TREE = {
  groups: [
    ["provider", "Model providers."],
    ["provider pool", "Model-provider pools."],
  ],
  leaves: PROVIDER_LEAVES,
} as const;
