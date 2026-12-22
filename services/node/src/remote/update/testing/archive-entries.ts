import type { TarEntry } from "./tar.js";

export const GOOD: readonly TarEntry[] = [
  { mode: 0o755, name: "package/", type: "5" },
  { mode: 0o755, name: "package/dist/", type: "5" },
  { data: "bundle", mode: 0o755, name: "package/dist/bin.mjs" },
  { data: "{}", name: "package/package.json" },
];

/** The limits of a caller that turns the symbolic-link rule on. */
export const WITH_LINKS = {
  maximumBytes: 1024 * 1024,
  maximumEntries: 100,
  maximumLinks: 4,
} as const;

export const link = (name: string, linkname: string): TarEntry => ({
  linkname,
  mode: 0o777,
  name,
  type: "2",
});
