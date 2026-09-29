export const siteBundleBudget = {
  forbiddenClientModuleSubstrings: [
    "@vllnt/ui/dist/components/banner",
    "@vllnt/ui/dist/components/separator",
  ],
  maximumSingleChunkBytes: 240_000,
  maximumStaticChunkBytes: 600_000,
} as const;
