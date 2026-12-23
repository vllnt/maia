import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  CHECKSUMS_ASSET,
  PROJECT_ASSET,
  quoted,
  refuse,
} from "../base/index.js";

const JOURNAL_FORMAT = "maia.release-journal/v1";
const INSTALL_FORMAT = "maia.release-install/v1";
const PROJECT_FORMAT = "maia.release-project/v1";

const digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

/**
 * Written first into a staging directory: proof that an install created it,
 * so a later run may remove it.
 */
export const journalSchema = Schema.Struct({
  format: Schema.Literal(JOURNAL_FORMAT),
  version: Schema.String,
});

/**
 * The completion marker. An install writes it last, before it renames the
 * staging directory into place, with the digests of everything the version
 * used.
 */
export const installRecordSchema = Schema.Struct({
  format: Schema.Literal(INSTALL_FORMAT),
  projectSha256: digest,
  tarballs: Schema.Array(
    Schema.Struct({ name: Schema.String, sha256: digest }),
  ),
  version: Schema.String,
});

export type InstallRecord = typeof installRecordSchema.Type;

/**
 * The pnpm project a release freezes, as the build that tested it wrote it:
 * the installer writes these files as they are and runs this pnpm.
 */
export const projectSchema = Schema.Struct({
  files: Schema.Struct({
    lockfile: Schema.String,
    packageJson: Schema.String,
    workspace: Schema.String,
  }),
  format: Schema.Literal(PROJECT_FORMAT),
  pnpm: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
});

export type ReleaseProject = typeof projectSchema.Type;

const formatOnly = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ format: Schema.String })),
);

export const decoder = <TSchema extends Schema.Codec<unknown, unknown>>(
  schema: TSchema,
  format: string,
  label: string,
) => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema), {
    onExcessProperty: "error",
  });
  return (text: string): Effect.Effect<TSchema["Type"], NodeRuntimeError> =>
    Effect.gen(function* () {
      const found = yield* formatOnly(text).pipe(
        Effect.mapError(() => refuse(`The ${label} is not valid JSON.`)),
      );
      if (found.format !== format) {
        return yield* Effect.fail(
          refuse(
            `The ${label} has format ${quoted(found.format)}; this build reads ${format}. Use a newer maia-node.`,
          ),
        );
      }
      return yield* decode(text).pipe(
        Effect.mapError(() => refuse(`The ${label} is malformed.`)),
      );
    });
};

export const decodeJournal = decoder(
  journalSchema,
  JOURNAL_FORMAT,
  "install journal",
);

export const decodeInstallRecord = decoder(
  installRecordSchema,
  INSTALL_FORMAT,
  "install record",
);

export const decodeProject = decoder(
  projectSchema,
  PROJECT_FORMAT,
  "install project",
);

export const encodeJournal = (version: string): string =>
  `${JSON.stringify({ format: JOURNAL_FORMAT, version })}\n`;

export const makeInstallRecord = (
  fields: Omit<InstallRecord, "format">,
): InstallRecord => ({ format: INSTALL_FORMAT, ...fields });

export const encodeInstallRecord = (record: InstallRecord): string =>
  `${JSON.stringify(record)}\n`;

export const sha256Hex = (bytes: string | Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export type ReleaseTarball = {
  readonly name: string;
  readonly packageId: string;
  readonly sha256: string;
};

export type ReleaseChecksums = {
  readonly projectSha256: string;
  readonly tarballs: readonly ReleaseTarball[];
};

const REQUIRED_PACKAGES = ["cli", "node"] as const;

/**
 * A published package name: lowercase words joined by single hyphens, such
 * as `node` or `client-core`. The shape stays open to packages a later
 * release adds, so this build can install it; the install then requires every
 * listed package in the tree at this version.
 */
const packageName = /^[a-z]+(?:-[a-z]+)*$/u;

const tarballPackage = (name: string, version: string): string | undefined => {
  const prefix = "maiaos-";
  const suffix = `-${version}.tgz`;
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) return undefined;
  const middle = name.slice(prefix.length, name.length - suffix.length);
  return packageName.test(middle) ? `@maiaos/${middle}` : undefined;
};

const checksumLine = /^([0-9a-f]{64}) [ *]([A-Za-z0-9._-]+)$/u;

type Listed = { readonly name: string; readonly sha256: string };

const parseLines = (text: string): readonly Listed[] | undefined => {
  const lines = text.split("\n").filter((line) => line !== "");
  const listed = lines.flatMap((line) => {
    const match = checksumLine.exec(line);
    return match?.[1] === undefined || match[2] === undefined
      ? []
      : [{ name: match[2], sha256: match[1] }];
  });
  return listed.length === lines.length ? listed : undefined;
};

const hasRequiredPackages = (tarballs: readonly ReleaseTarball[]): boolean =>
  REQUIRED_PACKAGES.every((id) =>
    tarballs.some(({ packageId }) => packageId === `@maiaos/${id}`),
  );

/**
 * The tarballs an install record lists, with the package each one holds. A
 * record that names a file that is not a package tarball of its version, or
 * lacks a required package, describes no tree this build installed.
 */
export const tarballsOfRecord = (
  record: InstallRecord,
): Effect.Effect<readonly ReleaseTarball[], NodeRuntimeError> => {
  const tarballs = record.tarballs.flatMap(({ name, sha256 }) => {
    const packageId = tarballPackage(name, record.version);
    return packageId === undefined ? [] : [{ name, packageId, sha256 }];
  });
  return tarballs.length === record.tarballs.length &&
    hasRequiredPackages(tarballs)
    ? Effect.succeed(tarballs)
    : Effect.fail(
        refuse(
          `The install record of ${record.version} lists a file that is not one of its package tarballs, or misses a package.`,
        ),
      );
};

/**
 * Reads a release's `SHA256SUMS`: the install project and one tarball per package at
 * this version, and nothing else. A file the build did not list, a name
 * listed twice or a missing package marks a different release.
 */
export const parseChecksums = (
  text: string,
  version: string,
): Effect.Effect<ReleaseChecksums, NodeRuntimeError> =>
  Effect.gen(function* () {
    const listed = parseLines(text);
    if (listed === undefined) {
      return yield* Effect.fail(refuse(`${CHECKSUMS_ASSET} is malformed.`));
    }
    const project = listed.filter(({ name }) => name === PROJECT_ASSET);
    const tarballs = listed.flatMap(({ name, sha256 }) => {
      const packageId = tarballPackage(name, version);
      return packageId === undefined ? [] : [{ name, packageId, sha256 }];
    });
    const [only] = project;
    const complete =
      project.length === 1 &&
      project.length + tarballs.length === listed.length &&
      new Set(listed.map(({ name }) => name)).size === listed.length &&
      hasRequiredPackages(tarballs);
    if (only === undefined || !complete) {
      return yield* Effect.fail(
        refuse(
          `${CHECKSUMS_ASSET} for ${version} must list the package tarballs and ${PROJECT_ASSET}, and nothing else.`,
        ),
      );
    }
    return { projectSha256: only.sha256, tarballs };
  });
