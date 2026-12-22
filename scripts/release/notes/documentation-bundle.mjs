import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun } from "../../dev/environment.mjs";
import { runChecked } from "../../lib/process.mjs";

import {
  buildReferenceIndex,
  CHANGELOG_NAME,
  checkReferenceAssets,
  DOCS_BUNDLE_NAME,
  REFERENCE_INDEX_NAME,
} from "./reference-assets.mjs";

/**
 * The docs and the changelog of a canary at its tag (DOCS-1d). `write` adds
 * three files to the directory that holds the release's reference assets:
 * `docs-bundle.tar` (the tag's `docs/` tree, the layout the docs site imports),
 * `CHANGELOG.md` as the tag holds it (D-250: the tag's tree carries its own
 * heading, main's copy never does) and `maia-reference-index.json`, which
 * lists all five files with their size and SHA-256. It reads the tag's
 * objects, never the working tree, and the same tag gives the same bytes: the
 * script sets the two Git settings that change archive bytes, so no runner
 * configuration can.
 *
 * `check` fails, naming the file, when an asset is missing or does not match
 * its index entry, or when the directory holds a file the index does not list.
 */

const usage =
  "Usage: documentation-bundle.mjs write|check --directory D --sha S --version V";
const GIT_OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024;
const ARCHIVE_SETTINGS = ["-c", "core.autocrlf=false", "-c", "tar.umask=022"];

/** @param {ReadonlyArray<string>} arguments_ */
const releaseOptions = (arguments_) => {
  const { values } = parseArgs({
    args: [...arguments_],
    options: {
      directory: { type: "string" },
      sha: { type: "string" },
      version: { type: "string" },
    },
  });
  const { directory, sha, version } = values;
  if (!directory || !sha || !version)
    throw new Error("Expected --directory, --sha and --version.");
  return { directory: resolve(directory), sha, version };
};

/**
 * Writes the docs bundle, the changelog and the index of the tag `v<version>`
 * into the directory of the release's reference assets.
 * @param {Readonly<{ args: ReadonlyArray<string>; root: string }>} options
 */
export const writeDocumentationBundle = ({ args, root }) => {
  const { directory, sha, version } = releaseOptions(args);
  const tag = `refs/tags/v${version}`;
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) =>
    runChecked({
      arguments: arguments_,
      command: "git",
      cwd: root,
      maximumBufferBytes: GIT_OUTPUT_LIMIT_BYTES,
    });
  mkdirSync(directory, { recursive: true });
  git([
    ...ARCHIVE_SETTINGS,
    "archive",
    "--format=tar",
    "--output",
    join(directory, DOCS_BUNDLE_NAME),
    tag,
    "docs",
  ]);
  writeFileSync(
    join(directory, CHANGELOG_NAME),
    git(["cat-file", "blob", `${tag}:${CHANGELOG_NAME}`]),
  );
  writeFileSync(
    join(directory, REFERENCE_INDEX_NAME),
    buildReferenceIndex({ directory, sha, version }),
  );
};

/** @param {Readonly<{ args: ReadonlyArray<string> }>} options */
export const checkDocumentationBundle = ({ args }) => {
  checkReferenceAssets(releaseOptions(args));
};

if (isDirectRun(import.meta.url)) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    if (command === "write")
      writeDocumentationBundle({ args: rest, root: process.cwd() });
    else if (command === "check") checkDocumentationBundle({ args: rest });
    else throw new Error(usage);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
