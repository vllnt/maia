import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { runChecked } from "../lib/process.mjs";

/**
 * One version for every public package, and the channel it ships on. The
 * repository holds the base version in `version.txt`; CI derives pre-release
 * versions from it and never commits them. Maia publishes canary and nightly
 * builds; stable and next stay blocked until the owner lifts it (D-132), so
 * nothing here produces their versions. See docs/release.md.
 */

/** @typedef {"canary" | "next" | "nightly" | "stable"} ReleaseChannel */
/** @typedef {"canary" | "nightly"} PublishedChannel */
/** @typedef {"major" | "minor" | "none" | "patch"} ReleaseBump */
/**
 * @typedef {{ major: number; minor: number; patch: number;
 * prerelease: readonly string[] }} ParsedVersion
 */

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
const numericIdentifier = /^(?:0|[1-9]\d*)$/u;

/** @param {string} text @returns {ParsedVersion} */
export const parseVersion = (text) => {
  const match = versionPattern.exec(text.trim());
  if (match === null) throw new TypeError(`Invalid version: ${text}`);
  const prerelease = match[4] === undefined ? [] : match[4].split(".");
  if (
    prerelease.some(
      (part) => /^\d+$/u.test(part) && !numericIdentifier.test(part),
    )
  ) {
    throw new TypeError(`Invalid version: ${text}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
};

/** @param {ParsedVersion} version */
const formatVersion = (version) =>
  `${String(version.major)}.${String(version.minor)}.${String(version.patch)}${
    version.prerelease.length === 0 ? "" : `-${version.prerelease.join(".")}`
  }`;

/**
 * The channel is a property of the version, never a separate setting:
 * `-rc.N` is next, `-nightly.DATE.N` nightly, `-canary.N` canary, none stable.
 * @param {string} text
 * @returns {ReleaseChannel}
 */
export const channelOf = (text) => {
  const [kind] = parseVersion(text).prerelease;
  if (kind === undefined) return "stable";
  if (kind === "rc") return "next";
  if (kind === "nightly") return "nightly";
  if (kind === "canary") return "canary";
  throw new TypeError(`Version ${text} belongs to no release channel.`);
};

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
 * The stable version the next release ships: `version.txt` holds the last
 * stable release, and every release after it moves at least one patch.
 * @param {string} lastStable
 * @param {readonly string[]} messages
 */
export const upcomingVersion = (lastStable, messages) => {
  const bump = bumpFromCommits(messages, parseVersion(lastStable).major);
  return applyBump(lastStable, bump === "none" ? "patch" : bump);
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
 * A pre-release of the upcoming base version, so it sorts after every
 * release before it and before the stable release it leads to.
 * @param {{ base: string; channel: PublishedChannel; date: string;
 * sequence: number }} input `date` is YYYYMMDD
 */
export const prereleaseVersion = ({ base, channel, date, sequence }) => {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new TypeError("The pre-release sequence must be a positive integer.");
  }
  if (channel === "nightly" && !/^\d{8}$/u.test(date)) {
    throw new TypeError("The nightly date must be YYYYMMDD.");
  }
  const parsed = parseVersion(base);
  if (parsed.prerelease.length > 0) {
    throw new TypeError(`The base version ${base} must not be a pre-release.`);
  }
  const prerelease =
    channel === "nightly"
      ? ["nightly", String(Number(date)), String(sequence)]
      : ["canary", String(sequence)];
  return formatVersion({ ...parsed, prerelease });
};

/**
 * The channel of a version Maia may publish, which is also its npm dist-tag;
 * any other version throws. This is the stable block every publishing path
 * shares: a stable or next version, or a pre-release of another shape, never
 * passes.
 * @param {string} version
 * @returns {PublishedChannel}
 */
export const publishedChannelOf = (version) => {
  const channel = channelOf(version);
  if (channel !== "canary" && channel !== "nightly") {
    throw new TypeError(
      `Maia publishes canary and nightly versions only, not ${version}: stable and next stay blocked until the owner lifts it (D-132).`,
    );
  }
  const { major, minor, patch, prerelease } = parseVersion(version);
  const [, first = "", second = ""] = prerelease;
  const expected = prereleaseVersion({
    base: `${String(major)}.${String(minor)}.${String(patch)}`,
    channel,
    date: first,
    sequence: Number(channel === "nightly" ? second : first),
  });
  if (expected !== version) {
    throw new TypeError(`${version} is not a ${channel} version Maia builds.`);
  }
  return channel;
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

/** @param {string} tag a tag such as `v0.4.0`; pre-release tags are not stable */
const isStableTag = (tag) => {
  const match = versionPattern.exec(tag.slice(1));
  return tag.startsWith("v") && match !== null && match[4] === undefined;
};

/** @param {string} root versions of the `v*` tags */
const taggedVersions = (root) =>
  git(root, ["tag", "--list", "v*"])
    .split("\n")
    .filter((tag) => tag.startsWith("v"))
    .map((tag) => tag.slice(1));

/**
 * Commit messages since the last stable tag (all history if none).
 * @param {string} root
 */
const commitsSinceLastStable = (root) => {
  const lastStable = git(root, ["tag", "--list", "v*", "--sort=-v:refname"])
    .split("\n")
    .find((tag) => isStableTag(tag));
  const range = lastStable === undefined ? "HEAD" : `${lastStable}..HEAD`;
  const log = git(root, ["log", "--format=%B%x00", range]);
  return log
    .split("\0")
    .map((message) => message.trim())
    .filter((message) => message !== "");
};

/**
 * The next free sequence after a pre-release prefix such as
 * `0.2.0-nightly.20261001`, counting each version already tagged or
 * published.
 * @param {string} prefix @param {ReadonlyArray<string>} versions
 */
const nextSequence = (prefix, versions) =>
  versions
    .filter((version) => version.startsWith(`${prefix}.`))
    .map((version) => Number(version.slice(prefix.length + 1)))
    .filter((sequence) => Number.isSafeInteger(sequence))
    .reduce((highest, sequence) => Math.max(highest, sequence), 0) + 1;

/**
 * The version the next build of a channel publishes, after every version of
 * that prefix already tagged in Git or `published` to npm. Asking for stable
 * or next throws (D-132).
 * @param {{ channel: ReleaseChannel; date: string;
 * published?: ReadonlyArray<string>; root: string }} input
 * @returns {{ channel: PublishedChannel; version: string }}
 */
export const resolveRelease = ({ channel, date, published = [], root }) => {
  if (channel !== "canary" && channel !== "nightly") {
    throw new TypeError(
      `Maia publishes canary and nightly builds only, not ${channel}: stable and next stay blocked until the owner lifts it (D-132).`,
    );
  }
  const upcoming = upcomingVersion(
    readBaseVersion(root),
    commitsSinceLastStable(root),
  );
  const prefix =
    channel === "nightly"
      ? `${upcoming}-nightly.${String(Number(date))}`
      : `${upcoming}-canary`;
  return {
    channel,
    version: prereleaseVersion({
      base: upcoming,
      channel,
      date,
      sequence: nextSequence(prefix, [...taggedVersions(root), ...published]),
    }),
  };
};
