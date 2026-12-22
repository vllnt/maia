/** A hand-made install of release `r` on `vps` with `flags` added. */
export const installWith = (...flags: string[]): string[] => [
  "remote",
  "install",
  "vps",
  "--release",
  "r",
  "--node-runtime",
  "n",
  ...flags,
];
