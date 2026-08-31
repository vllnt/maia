import { lstatSync, realpathSync } from "node:fs";

export type BuiltSessionRootIdentity = {
  readonly canonicalPath: string;
  readonly device: number;
  readonly inode: number;
  readonly ownedByThisAuthority: boolean;
  readonly symbolicLink: boolean;
};

/** Pure filesystem observation; it never registers or mutates authority. */
export const captureRootIdentity = (
  rootPath: string,
  ownedByThisAuthority = false,
): BuiltSessionRootIdentity => {
  const stats = lstatSync(rootPath);
  return {
    canonicalPath: stats.isSymbolicLink() ? rootPath : realpathSync(rootPath),
    device: stats.dev,
    inode: stats.ino,
    ownedByThisAuthority,
    symbolicLink: stats.isSymbolicLink(),
  };
};

/** Pure exact-identity comparison against a fresh filesystem observation. */
export const rootIdentityMatches = (input: {
  readonly expected: BuiltSessionRootIdentity;
  readonly rootPath: string;
}): boolean => {
  try {
    const actual = captureRootIdentity(input.rootPath);
    return (
      !actual.symbolicLink &&
      !input.expected.symbolicLink &&
      actual.canonicalPath === input.expected.canonicalPath &&
      actual.device === input.expected.device &&
      actual.inode === input.expected.inode
    );
  } catch {
    return false;
  }
};
