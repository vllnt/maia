import { Schema } from "effect";

import {
  PROCESS_HOST_PROTOCOL_VERSION,
  type ProcessHostTargetTriple,
} from "../protocol/index.js";

import { nativeHostPlatformFor } from "./platform.js";

declare const MAIA_NODE_PROCESS_HOSTS: string | undefined;

const processHostsDefine = "MAIA_NODE_PROCESS_HOSTS";
const sha256Pattern = /^[0-9a-f]{64}$/u;
const targetTriples = new Set<ProcessHostTargetTriple>([
  "darwin-arm64",
  "linux-x64",
  "win32-x64",
]);

const expectedBasename = (targetTriple: string): string =>
  `maia-process-host-${targetTriple}${targetTriple === "win32-x64" ? ".exe" : ""}`;

const knownTargetTriple = (
  value: string,
): ProcessHostTargetTriple | undefined =>
  [...targetTriples].find((targetTriple) => targetTriple === value);

const invalidIdentity = (): TypeError =>
  new TypeError("The embedded native process-host identity is invalid.");

export type NativeProcessHostReleaseIdentity = {
  readonly basename: string;
  readonly protocolVersion: number;
  readonly sha256: string;
  readonly targetTriple: ProcessHostTargetTriple;
};

type EmbeddedIdentity = {
  readonly basename: string;
  readonly protocolVersion: number;
  readonly sha256: string;
  readonly targetTriple: string;
};

/** Checks one helper's identity against the protocol, its target and its digest. */
export const validateNativeProcessHostReleaseIdentity = (
  input: EmbeddedIdentity,
): NativeProcessHostReleaseIdentity => {
  const { basename, protocolVersion, sha256 } = input;
  const targetTriple = knownTargetTriple(input.targetTriple);
  if (
    protocolVersion !== PROCESS_HOST_PROTOCOL_VERSION ||
    targetTriple === undefined ||
    basename !== expectedBasename(targetTriple) ||
    !sha256Pattern.test(sha256)
  ) {
    throw invalidIdentity();
  }
  return { basename, protocolVersion, sha256, targetTriple };
};

const hostRowsSchema = Schema.Array(
  Schema.Struct({
    basename: Schema.String,
    protocolVersion: Schema.Number,
    sha256: Schema.String,
    target: Schema.String,
  }),
);

const decodeHostRows = Schema.decodeUnknownSync(
  Schema.fromJsonString(hostRowsSchema),
  { onExcessProperty: "error" },
);

const decodeRows = (json: string): ReturnType<typeof decodeHostRows> => {
  try {
    return decodeHostRows(json);
  } catch {
    throw invalidIdentity();
  }
};

/**
 * Reads the build's helper list: one validated identity per target, none
 * twice. A list that is empty, malformed or has a bad row is invalid.
 */
export const parseNativeProcessHosts = (
  json: string,
): readonly NativeProcessHostReleaseIdentity[] => {
  const identities = decodeRows(json).map((row) =>
    validateNativeProcessHostReleaseIdentity({
      basename: row.basename,
      protocolVersion: row.protocolVersion,
      sha256: row.sha256,
      targetTriple: row.target,
    }),
  );
  const targets = new Set(identities.map(({ targetTriple }) => targetTriple));
  if (identities.length === 0 || targets.size !== identities.length) {
    throw invalidIdentity();
  }
  return identities;
};

/**
 * The JSON a build embeds as `MAIA_NODE_PROCESS_HOSTS`, sorted by target, or
 * `undefined` when the build carries no helper. The runtime parser checks the
 * list first, so a bad list fails the build, not the install.
 */
export const serializeNativeProcessHosts = (
  identities: readonly EmbeddedIdentity[],
): string | undefined => {
  if (identities.length === 0) return undefined;
  const json = JSON.stringify(
    identities
      .toSorted((left, right) =>
        left.targetTriple.localeCompare(right.targetTriple),
      )
      .map(({ basename, protocolVersion, sha256, targetTriple }) => ({
        basename,
        protocolVersion,
        sha256,
        target: targetTriple,
      })),
  );
  parseNativeProcessHosts(json);
  return json;
};

const embeddedDefine = (value: string | undefined): string =>
  JSON.stringify(value) ?? "undefined";

/** The esbuild defines that bind a bundle's helper list; no list binds `undefined`. */
export const embeddedNativeProcessHostDefines = (
  identities: readonly NativeProcessHostReleaseIdentity[] = [],
): Readonly<Record<string, string>> => ({
  [processHostsDefine]: embeddedDefine(serializeNativeProcessHosts(identities)),
});

/**
 * The helper that matches an operating system and CPU. A build that ships none
 * for it throws, so the Node refuses to start there.
 */
export const selectNativeProcessHost = (
  identities: readonly NativeProcessHostReleaseIdentity[],
  runtime: {
    readonly architecture: string;
    readonly platform: NodeJS.Platform;
  },
): NativeProcessHostReleaseIdentity => {
  const targetTriple = nativeHostPlatformFor(
    runtime.platform,
    runtime.architecture,
  )?.targetTriple;
  const selected = identities.find(
    (identity) => identity.targetTriple === targetTriple,
  );
  if (selected === undefined) {
    const shipped = identities.map((identity) => identity.targetTriple);
    throw new TypeError(
      `No native process host shipped for ${runtime.platform}-${runtime.architecture}; this build carries ${shipped.join(", ")}.`,
    );
  }
  return selected;
};

/**
 * The embedded helper for the running platform, or `undefined` when the build
 * carries no helper at all.
 */
export const readEmbeddedNativeProcessHostReleaseIdentity = ():
  NativeProcessHostReleaseIdentity | undefined =>
  MAIA_NODE_PROCESS_HOSTS === undefined
    ? undefined
    : selectNativeProcessHost(
        parseNativeProcessHosts(MAIA_NODE_PROCESS_HOSTS),
        {
          architecture: process.arch,
          platform: process.platform,
        },
      );
