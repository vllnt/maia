import { createHash } from "node:crypto";

import { Effect, Layer } from "effect";

import { ReleaseSource } from "../../release/index.js";

export const NIGHTLY_1 = "0.1.0-nightly.20261023.1";

export const NIGHTLY_2 = "0.1.0-nightly.20261023.2";

export const NIGHTLY_3 = "0.1.0-nightly.20261024.1";

export const NIGHTLY_4 = "0.1.0-nightly.20261025.1";

export const CANARY_2 = "0.1.0-canary.2";

/** The published package names, as `RELEASE_PACKAGES` in scripts/release orders them. */
export const PACKAGES = [
  "protocol",
  "sdk",
  "agent",
  "node",
  "client-core",
  "cli",
] as const;

export type FakeAssets = ReadonlyMap<string, Uint8Array>;

const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** The pnpm version the fake `pnpm` reports and a release names by default. */
export const FAKE_PNPM_VERSION = "11.20.0";

const projectAsset = (
  version: string,
  pnpm: string,
  pinned: boolean,
): string => {
  const specs = Object.fromEntries(
    PACKAGES.map((name) => [
      `@maiaos/${name}`,
      `file:tarballs/maiaos-${name}-${version}.tgz`,
    ]),
  );
  const packageManager = pinned ? { packageManager: `pnpm@${pnpm}` } : {};
  return JSON.stringify({
    files: {
      lockfile: `lock for ${version}\n`,
      packageJson: `${JSON.stringify({ dependencies: specs, name: "maia-install-check", ...packageManager, private: true, version: "0.0.0" })}\n`,
      workspace: `overrides:\n${Object.entries(specs)
        .map(([id, spec]) => `  "${id}": "${spec}"\n`)
        .join("")}`,
    },
    format: "maia.release-project/v1",
    pnpm,
  });
};

/**
 * The files a release holds: one tarball per published package, the install project and the list
 * of their digests. `pnpm` is the version the project names, in its
 * `packageManager` too unless `pinned` is false, as releases before that pin.
 */
export const fakeAssets = (
  version: string,
  {
    pinned = true,
    pnpm = FAKE_PNPM_VERSION,
  }: { readonly pinned?: boolean; readonly pnpm?: string } = {},
): Map<string, Uint8Array> => {
  const files = new Map<string, Uint8Array>(
    PACKAGES.map((name) => [
      `maiaos-${name}-${version}.tgz`,
      Buffer.from(`tarball ${name} ${version}`),
    ]),
  );
  files.set(
    "maia-install.json",
    Buffer.from(projectAsset(version, pnpm, pinned)),
  );
  const sums = [...files]
    .map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`)
    .join("");
  files.set("SHA256SUMS", Buffer.from(sums));
  return files;
};

export type SourceCalls = string[];

/** A source that serves these releases and dist-tags and records each request. */
export const fakeSource = (
  releases: ReadonlyMap<string, FakeAssets>,
  tags: Readonly<Record<string, string>>,
  calls: SourceCalls = [],
) =>
  Layer.succeed(
    ReleaseSource,
    ReleaseSource.of({
      fetchAsset: (version, name) => {
        calls.push(`asset ${version} ${name}`);
        const bytes = releases.get(version)?.get(name);
        return bytes === undefined
          ? Effect.die(new Error(`No fake asset ${name} for ${version}`))
          : Effect.succeed(bytes);
      },
      resolveChannel: (channel) => {
        calls.push(`channel ${channel}`);
        const version = tags[channel];
        return version === undefined
          ? Effect.die(new Error(`No fake tag ${channel}`))
          : Effect.succeed(version);
      },
    }),
  );

/** The fake releases every release test serves. */
export const fakeReleases: ReadonlyMap<string, FakeAssets> = new Map(
  [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, NIGHTLY_4, CANARY_2].map(
    (version) => [version, fakeAssets(version)] as const,
  ),
);

/** The dist-tags the fake registry names: canary and nightly each point at their newest build. */
export const FAKE_TAGS = { canary: CANARY_2, nightly: NIGHTLY_2 };
