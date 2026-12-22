import { join, posix } from "node:path";

import { Effect } from "effect";

import { PANEL_DIRECTORY } from "../../host/index.js";

import { packageFile } from "./agent-package.js";
import { invalid, type ReleaseManifest } from "./manifest.js";

/** The role of each file of the local panel's build in the release manifest. */
const PANEL_ROLE = "panel";

/**
 * One panel file: the manifest lists it in `panel/` beside the launcher's own
 * path. The build holds it in `panel/` beside the manifest, never as a link,
 * and its digest has to match the manifest's.
 */
const panelFile = (
  root: string,
  manifest: ReleaseManifest,
  artifact: ReleaseManifest["artifacts"][number],
) =>
  Effect.gen(function* () {
    const relative = posix.relative(
      posix.dirname(manifest.application.path),
      artifact.path,
    );
    if (!relative.startsWith(`${PANEL_DIRECTORY}/`)) {
      return yield* Effect.fail(
        invalid(
          `${artifact.path} is not in ${PANEL_DIRECTORY}/ beside the launcher.`,
        ),
      );
    }
    const path = relative.slice(PANEL_DIRECTORY.length + 1);
    const file = yield* packageFile(root, path, "The panel build");
    return file?.sha256 === artifact.sha256
      ? file
      : yield* Effect.fail(
          invalid(
            `${relative} does not match the SHA-256 in the release manifest.`,
          ),
        );
  });

/**
 * The local panel's files, as the manifest lists them with the `panel` role.
 * A manifest that lists none ships no panel. One that lists files without the
 * page fails, because the Node would answer 404 on every panel path.
 */
export const readPanel = (directory: string, manifest: ReleaseManifest) =>
  Effect.gen(function* () {
    const listed = manifest.artifacts.filter(({ role }) => role === PANEL_ROLE);
    if (listed.length === 0) return;
    const root = join(directory, PANEL_DIRECTORY);
    const files = yield* Effect.forEach(listed, (artifact) =>
      panelFile(root, manifest, artifact),
    );
    if (!files.some(({ path }) => path === "index.html")) {
      return yield* Effect.fail(
        invalid(`The release panel has no ${PANEL_DIRECTORY}/index.html.`),
      );
    }
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    return { bytes, files, root };
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(invalid(`Could not read the panel build: ${error.message}`)),
    ),
  );
