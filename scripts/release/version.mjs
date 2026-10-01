import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runChecked } from "../lib/process.mjs";

/**
 * One version for every public package, and the channel it ships on. The
 * repository holds the base version in `version.txt`; CI derives pre-release
 * versions from it and never commits them. See docs/release.md.
 */

/** @typedef {"canary" | "next" | "nightly" | "stable"} ReleaseChannel */
/** @typedef {"major" | "minor" | "none" | "patch"} ReleaseBump */
/**
 * @typedef {{ major: number; minor: number; patch: number;
 * prerelease: readonly string[] }} ParsedVersion
 */

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
const numericIdentifier = /^(?:0|[1-9]\d*)$/u;

/** @type {Readonly<Record<ReleaseChannel, string>>} */
export const distributionTagByChannel = Object.freeze({
  canary: "canary",
  next: "next",
  nightly: "nightly",
  stable: "latest",
});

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
export const formatVersion = (version) =>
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
 * @param {{ base: string; channel: Exclude<ReleaseChannel, "stable">;
 * date: string; sequence: number }} input `date` is YYYYMMDD
 */
export const prereleaseVersion = ({ base, channel, date, sequence }) => {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new TypeError("The pre-release sequence must be a positive integer.");
  }
  if (channel === "nightly" && !/^\d{8}$/u.test(date)) {
    throw new TypeError("The nightly date must be YYYYMMDD.");
  }
  const parsed = parseVersion(base);
  const prerelease =
    channel === "nightly"
      ? ["nightly", String(Number(date)), String(sequence)]
      : [channel === "next" ? "rc" : "canary", String(sequence)];
  return formatVersion({ ...parsed, prerelease });
};

/** @param {string} root */
export const readBaseVersion = (root) => {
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

/**
 * Commit messages since the last stable tag (all history if none).
 * @param {string} root
 */
export const commitsSinceLastStable = (root) => {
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
 * The next free sequence for a pre-release prefix such as `0.2.0-nightly.20261001`.
 * @param {string} root @param {string} prefix
 */
export const nextSequence = (root, prefix) =>
  git(root, ["tag", "--list", `v${prefix}.*`])
    .split("\n")
    .map((tag) => Number(tag.slice(prefix.length + 2)))
    .filter((sequence) => Number.isSafeInteger(sequence))
    .reduce((highest, sequence) => Math.max(highest, sequence), 0) + 1;

/**
 * @param {{ channel: ReleaseChannel; date: string; root: string;
 * sequence?: number }} input
 */
export const resolveRelease = ({ channel, date, root, sequence }) => {
  const upcoming = upcomingVersion(
    readBaseVersion(root),
    commitsSinceLastStable(root),
  );
  if (channel === "stable") {
    return {
      channel,
      distTag: distributionTagByChannel.stable,
      version: upcoming,
    };
  }
  const kind = channel === "next" ? "rc" : channel;
  const prefix =
    channel === "nightly"
      ? `${upcoming}-nightly.${String(Number(date))}`
      : `${upcoming}-${kind}`;
  return {
    channel,
    distTag: distributionTagByChannel[channel],
    version: prereleaseVersion({
      base: upcoming,
      channel,
      date,
      sequence: sequence ?? nextSequence(root, prefix),
    }),
  };
};

/** @param {string} value @returns {ReleaseChannel} */
const requireChannel = (value) => {
  if (
    value !== "canary" &&
    value !== "next" &&
    value !== "nightly" &&
    value !== "stable"
  ) {
    throw new TypeError(`Unknown channel: ${value}`);
  }
  return value;
};

const runResolve = () => {
  const { values } = parseArgs({
    options: {
      channel: { type: "string" },
      date: { type: "string" },
      root: { type: "string" },
      sequence: { type: "string" },
    },
  });
  const release = resolveRelease({
    channel: requireChannel(values.channel ?? "canary"),
    date:
      values.date ?? new Date().toISOString().slice(0, 10).replaceAll("-", ""),
    root: values.root ?? repositoryRoot,
    ...(values.sequence === undefined
      ? {}
      : { sequence: Number(values.sequence) }),
  });
  process.stdout.write(`${JSON.stringify(release)}\n`);
};

if (isDirectRun(import.meta.url)) {
  try {
    runResolve();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
