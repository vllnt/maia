import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  installableChannelOf,
  parseVersion,
} from "../../../packages/protocol/src/release/version.ts";
import { runChecked } from "../../lib/process.mjs";

/**
 * One version for every public package, and the channel it ships on. The
 * repository holds the base version of the canary line in `version.txt`; CI
 * derives pre-release versions from it and never commits them. Maia publishes
 * canary builds and no other channel (D-202), so nothing here produces or
 * accepts a stable, next or nightly version. The parsing and channel rules live in
 * `@maiaos/protocol` (`release/version.ts`), which Node loads as source here.
 * See https://maia-os.vllnt.com/en/docs/release.
 */

/** @typedef {import("../../../packages/protocol/src/release/version.ts").ReleaseChannel} ReleaseChannel */
/** @typedef {import("../../../packages/protocol/src/release/version.ts").ParsedVersion} ParsedVersion */
/** @typedef {"major" | "minor" | "none" | "patch"} ReleaseBump */

export {
  channelOf,
  parseVersion,
} from "../../../packages/protocol/src/release/version.ts";

/**
 * The channel of a version Maia may publish, which is its npm dist-tag: `canary`
 * (D-202). Any other version, nightly included, throws.
 * @param {string} version
 * @returns {"canary"}
 */
export const publishedChannelOf = (version) => {
  /** @type {string} */
  let channel;
  try {
    channel = installableChannelOf(version);
  } catch {
    channel = "refused";
  }
  if (channel !== "canary") {
    throw new TypeError(
      `Maia publishes canary builds only, not ${version} (D-202).`,
    );
  }
  return "canary";
};

/** @param {ParsedVersion} version */
const formatVersion = (version) =>
  `${String(version.major)}.${String(version.minor)}.${String(version.patch)}${
    version.prerelease.length === 0 ? "" : `-${version.prerelease.join(".")}`
  }`;

const conventionalHeader = /^(?<type>[a-z]+)(?:\([^)]*\))?(?<breaking>!)?: \S/u;

/** @type {Readonly<Record<ReleaseBump, number>>} */
const bumpRank = Object.freeze({ major: 3, minor: 2, none: 0, patch: 1 });

/** @param {string} message @param {number} major @returns {ReleaseBump} */
const commitBump = (message, major) => {
  const header = conventionalHeader.exec(message.split("\n", 1)[0] ?? "");
  if (
    header?.groups?.breaking === "!" ||
    /^BREAKING[ -]CHANGE: /mu.test(message)
  ) {
    return major === 0 ? "minor" : "major";
  }
  if (header?.groups?.type === "feat") return "minor";
  return header?.groups?.type === "fix" ? "patch" : "none";
};

/**
 * The bump a set of Conventional Commits asks for. While the major is 0 a
 * breaking change raises the minor, as SemVer allows for 0.x.
 * @param {readonly string[]} messages full commit messages
 * @param {number} major the current major version
 * @returns {ReleaseBump}
 */
export const bumpFromCommits = (messages, major) =>
  messages
    .map((message) => commitBump(message, major))
    .reduce(
      (highest, bump) => (bumpRank[bump] > bumpRank[highest] ? bump : highest),
      /** @type {ReleaseBump} */ ("none"),
    );

/**
 * The base version of the upcoming canary line: `version.txt` holds the base
 * the line builds on, and the line moves at least one patch past it.
 * @param {string} lastBase
 * @param {readonly string[]} messages
 */
export const upcomingVersion = (lastBase, messages) => {
  const bump = bumpFromCommits(messages, parseVersion(lastBase).major);
  return applyBump(lastBase, bump === "none" ? "patch" : bump);
};

/** @param {string} base @param {ReleaseBump} bump */
export const applyBump = (base, bump) => {
  const version = parseVersion(base);
  if (version.prerelease.length > 0) {
    throw new TypeError(`The base version ${base} must not be a pre-release.`);
  }
  if (bump === "major") {
    return formatVersion({
      major: version.major + 1,
      minor: 0,
      patch: 0,
      prerelease: [],
    });
  }
  if (bump === "minor") {
    return formatVersion({ ...version, minor: version.minor + 1, patch: 0 });
  }
  if (bump === "patch") {
    return formatVersion({ ...version, patch: version.patch + 1 });
  }
  return base;
};

/**
 * A canary of the upcoming base version, so it sorts after every earlier
 * line and before the plain version that number names.
 * @param {{ base: string; sequence: number }} input
 */
export const canaryVersion = ({ base, sequence }) => {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new TypeError("The pre-release sequence must be a positive integer.");
  }
  const parsed = parseVersion(base);
  if (parsed.prerelease.length > 0) {
    throw new TypeError(`The base version ${base} must not be a pre-release.`);
  }
  return formatVersion({ ...parsed, prerelease: ["canary", String(sequence)] });
};

/** @param {string} root */
const readBaseVersion = (root) => {
  const base = readFileSync(resolve(root, "version.txt"), "utf8").trim();
  if (parseVersion(base).prerelease.length > 0) {
    throw new TypeError("version.txt must hold a release version.");
  }
  return base;
};

/** @param {string} root @param {readonly string[]} commandArguments */
const git = (root, commandArguments) =>
  runChecked({ arguments: commandArguments, command: "git", cwd: root }).trim();

/** @param {string} tag a tag such as `v0.4.0`; pre-release tags are not a base release */
const isReleaseTag = (tag) => {
  if (!tag.startsWith("v")) return false;
  try {
    return parseVersion(tag.slice(1)).prerelease.length === 0;
  } catch {
    return false;
  }
};

/** @param {string} root versions of the `v*` tags */
const taggedVersions = (root) =>
  git(root, ["tag", "--list", "v*"])
    .split("\n")
    .filter((tag) => tag.startsWith("v"))
    .map((tag) => tag.slice(1));

/**
 * Commit messages since the last base release tag (all history if none; Maia
 * tags canaries, which carry a suffix, so none exists).
 * @param {string} root
 */
const commitsSinceLastRelease = (root) => {
  const lastRelease = git(root, ["tag", "--list", "v*", "--sort=-v:refname"])
    .split("\n")
    .find((tag) => isReleaseTag(tag));
  const range = lastRelease === undefined ? "HEAD" : `${lastRelease}..HEAD`;
  const log = git(root, ["log", "--format=%B%x00", range]);
  return log
    .split("\0")
    .map((message) => message.trim())
    .filter((message) => message !== "");
};

/**
 * The next free sequence after a pre-release prefix such as `0.2.0-canary`,
 * counting each version already tagged or published.
 * @param {string} prefix @param {ReadonlyArray<string>} versions
 */
const nextSequence = (prefix, versions) =>
  versions
    .filter((version) => version.startsWith(`${prefix}.`))
    .map((version) => Number(version.slice(prefix.length + 1)))
    .filter((sequence) => Number.isSafeInteger(sequence))
    .reduce((highest, sequence) => Math.max(highest, sequence), 0) + 1;

/**
 * The version the next canary publishes, after every canary of the upcoming
 * version already tagged in Git or `published` to npm. Asking for any other
 * channel throws (D-202).
 * @param {{ channel: ReleaseChannel;
 * published?: ReadonlyArray<string>; root: string }} input
 * @returns {{ channel: "canary"; version: string }}
 */
export const resolveRelease = ({ channel, published = [], root }) => {
  if (channel !== "canary") {
    throw new TypeError(
      `Maia publishes canary builds only, not ${channel} (D-202).`,
    );
  }
  const upcoming = upcomingVersion(
    readBaseVersion(root),
    commitsSinceLastRelease(root),
  );
  return {
    channel,
    version: canaryVersion({
      base: upcoming,
      sequence: nextSequence(`${upcoming}-canary`, [
        ...taggedVersions(root),
        ...published,
      ]),
    }),
  };
};
