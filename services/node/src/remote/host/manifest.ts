import { Option, Schema } from "effect";

import { PROFILE_PATTERN, RELEASE_ID_PATTERN } from "./quote.js";

export const MANIFEST_SCHEMA = "maia.remote-install/v1";
export const MAX_MANIFEST_RELEASES = 16;

const releaseId = Schema.String.check(Schema.isPattern(RELEASE_ID_PATTERN));

const installedRelease = Schema.Struct({
  id: releaseId,
  runtime: releaseId,
});

/**
 * `<root>/install.json`: what Maia installed in this root, in install order,
 * and which release the service runs. Uninstall removes what it lists and
 * nothing else. After an uninstall that keeps the profile's state, the
 * manifest stays with no active release and no releases, so a later install
 * of the same profile adopts that state.
 */
export const installManifestSchema = Schema.Struct({
  active: Schema.optional(releaseId),
  createdRoot: Schema.Boolean,
  previous: Schema.optional(releaseId),
  profile: Schema.String.check(Schema.isPattern(PROFILE_PATTERN)),
  releases: Schema.Array(installedRelease).check(
    Schema.isMaxLength(MAX_MANIFEST_RELEASES),
  ),
  schema: Schema.Literal(MANIFEST_SCHEMA),
  unit: Schema.String.check(
    Schema.isPattern(/^maia-node-[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.service$/u),
  ),
});

export type InstallManifest = typeof installManifestSchema.Type;
export type InstalledRelease = InstallManifest["releases"][number];

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(installManifestSchema),
);
const encodeManifest = Schema.encodeSync(
  Schema.fromJsonString(installManifestSchema),
);

/** A manifest the probe read, or undefined when it does not decode. */
export const readInstallManifest = (raw: string): InstallManifest | undefined =>
  Option.getOrUndefined(decodeManifest(raw));

/** One line of JSON, as the probe reads it back. */
export const writeInstallManifest = (manifest: InstallManifest): string =>
  encodeManifest(manifest);
