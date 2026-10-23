/**
 * The release version rules every Maia tool shares. The publish scripts load
 * this file as source (Node strips its types), so it stays free of imports.
 */

export const RELEASE_CHANNELS = [
  "canary",
  "next",
  "nightly",
  "stable",
] as const;

export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];

/** The channels Maia builds and installs while D-132 blocks stable and next. */
export type InstallableChannel = Extract<ReleaseChannel, "canary" | "nightly">;

export type ParsedVersion = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
};

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
const numericIdentifier = /^(?:0|[1-9]\d*)$/u;
const sequencePattern = /^[1-9]\d*$/u;
const nightlyDatePattern = /^\d{8}$/u;

/** Parses SemVer text; any other text throws a `TypeError`. */
export const parseVersion = (text: string): ParsedVersion => {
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

/**
 * The channel is a property of the version, never a separate setting:
 * `-rc.N` is next, `-nightly.DATE.N` nightly, `-canary.N` canary, none stable.
 */
export const channelOf = (text: string): ReleaseChannel => {
  const [kind] = parseVersion(text).prerelease;
  if (kind === undefined) return "stable";
  if (kind === "rc") return "next";
  if (kind === "nightly") return "nightly";
  if (kind === "canary") return "canary";
  throw new TypeError(`Version ${text} belongs to no release channel.`);
};

const isSequence = (text: string | undefined): boolean =>
  text !== undefined &&
  sequencePattern.test(text) &&
  Number.isSafeInteger(Number(text));

const isBuiltShape = (
  channel: InstallableChannel,
  prerelease: readonly string[],
): boolean =>
  channel === "nightly"
    ? prerelease.length === 3 &&
      nightlyDatePattern.test(prerelease[1] ?? "") &&
      isSequence(prerelease[2])
    : prerelease.length === 2 && isSequence(prerelease[1]);

const isBuiltVersion = (channel: InstallableChannel, version: string) => {
  const { major, minor, patch, prerelease } = parseVersion(version);
  return (
    version === version.trim() &&
    [major, minor, patch].every((part) => Number.isSafeInteger(part)) &&
    isBuiltShape(channel, prerelease)
  );
};

/**
 * The channel of a version Maia may publish or install, which is also its npm
 * dist-tag. `X.Y.Z-canary.N` and `X.Y.Z-nightly.YYYYMMDD.N` pass; stable,
 * next and every other pre-release shape, such as the retired
 * `-canary.<sha>.manual.N`, throw (D-132).
 */
export const installableChannelOf = (version: string): InstallableChannel => {
  const channel = channelOf(version);
  if (channel !== "canary" && channel !== "nightly") {
    throw new TypeError(
      `Maia publishes canary and nightly versions only, not ${version}: stable and next stay blocked until the owner lifts it (D-132).`,
    );
  }
  if (!isBuiltVersion(channel, version)) {
    throw new TypeError(`${version} is not a ${channel} version Maia builds.`);
  }
  return channel;
};
