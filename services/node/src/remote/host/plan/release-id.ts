import type { HostFacts } from "../assessment/index.js";

import { sha256 } from "./layout.js";
import type { ArtifactFile, PackageFile, ReleaseArtifacts } from "./model.js";

/** The `<sha256>  <path>` lines `sha256sum -c` reads, sorted by path. */
export const checksumLines = (
  files: readonly { readonly path: string; readonly sha256: string }[],
): string =>
  files
    .toSorted((left, right) => (left.path < right.path ? -1 : 1))
    .map((file) => `${file.sha256}  ${file.path}\n`)
    .join("");

export const packageDigest = (files: readonly PackageFile[]): string =>
  sha256(checksumLines(files));

/**
 * Content-addressed: the same artifacts always get the same release. The
 * panel joins the id when the release ships one, so a release without it
 * keeps the id it always had.
 */
export const releaseIdFor = (artifacts: ReleaseArtifacts): string =>
  `${artifacts.maiaVersion}-${sha256(
    [
      artifacts.bundle.sha256,
      artifacts.main.sha256,
      artifacts.helper.sha256,
      artifacts.agent.sha256,
      artifacts.runtime.sha256,
      artifacts.cli.sha256,
      ...(artifacts.panel === undefined
        ? []
        : [packageDigest(artifacts.panel.files)]),
    ].join("\n"),
  ).slice(0, 12)}`;

export const runtimeIdFor = (runtime: ArtifactFile): string =>
  `node-${runtime.sha256.slice(0, 12)}`;

/** The maia-node version a release id names (`<version>-<12 hex digits>`). */
export const releaseVersionOf = (releaseId: string): string =>
  releaseId.replace(/-[a-f0-9]{12}$/u, "");

export type Identity = {
  readonly releaseId: string;
  readonly runtimeId: string;
  readonly uploadRelease: boolean;
  readonly uploadRuntime: boolean;
};

export const identify = (
  facts: HostFacts,
  artifacts: ReleaseArtifacts,
): Identity => {
  const releaseId = releaseIdFor(artifacts);
  const runtimeId = runtimeIdFor(artifacts.runtime);
  return {
    releaseId,
    runtimeId,
    uploadRelease: !facts.versions.includes(releaseId),
    uploadRuntime: !facts.runtimes.includes(runtimeId),
  };
};
