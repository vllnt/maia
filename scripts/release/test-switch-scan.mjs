import { Buffer } from "node:buffer";
import console from "node:console";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun } from "../dev/environment.mjs";
import { inflateStandalonePayload } from "../lib/release/standalone-payload.mjs";

import { inspectNpmTarball } from "./npm-packages.mjs";

/**
 * Lists the environment variables the built release artifacts read, and
 * fails when one is a test switch: a release build compiles every test hook
 * out (`scripts/lib/release/release-build.mjs`), so no artifact may name one.
 *
 * A name is a test switch when one of its `_`-separated words is TEST,
 * FIXTURE or LIVE. The scan reads names, not read sites: a `process.env.NAME`
 * member read, or a `MAIA_` name in a quoted string, which is how Effect
 * `Config` reads a variable. It reads any `MAIA_` name token for test
 * switches, so a hook that forwards or unsets one fails too.
 *
 * @typedef {Readonly<{ body: Uint8Array | string; label: string }>} Artifact
 * @typedef {Readonly<{ environment: ReadonlyArray<string>; label: string; testSwitches: ReadonlyArray<string> }>} FileScan
 */

const testSwitchWord = /(?:^|_)(?:TEST|FIXTURE|LIVE)(?:_|$)/u;
const maiaNames = /\bMAIA_[A-Z0-9_]+\b/gu;
const memberReads = /\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)/gu;
const bracketReads = /\bprocess\.env\[["']([A-Za-z_][A-Za-z0-9_]*)["']\]/gu;
const quotedMaiaNames = /["'`](MAIA_[A-Z0-9_]+)["'`]/gu;
/** Files that hold no code: maps, declarations, documents, manifests and notices. */
const notCode = /\.(?:d\.ts|json|map|md|txt)$/u;

/** @param {string} name */
export const isTestSwitch = (name) => testSwitchWord.test(name);

/** @param {string} text @param {RegExp} pattern */
const captures = (text, pattern) =>
  [...text.matchAll(pattern)].map((match) => match[1] ?? match[0]);

/**
 * The names a text reads and the test switches among its `MAIA_` names.
 * @param {string} text
 */
export const scanText = (text) => ({
  environment: [
    ...new Set([
      ...captures(text, memberReads),
      ...captures(text, bracketReads),
      ...captures(text, quotedMaiaNames),
    ]),
  ].toSorted(),
  testSwitches: [
    ...new Set(captures(text, maiaNames).filter(isTestSwitch)),
  ].toSorted(),
});

/**
 * The text of one artifact file: a compressed standalone executable counts
 * through its inflated payload, and a payload that will not inflate throws.
 * @param {Artifact} artifact
 */
const textOf = ({ body, label }) => {
  const text = Buffer.from(body).toString("latin1");
  try {
    return `${text}\n${inflateStandalonePayload(text)}`;
  } catch (error) {
    throw new TypeError(
      `${label}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};

/** @param {Artifact} artifact @returns {FileScan} */
export const scanArtifact = (artifact) => ({
  ...(notCode.test(artifact.label)
    ? { environment: [], testSwitches: [] }
    : scanText(textOf(artifact))),
  label: artifact.label,
});

/** @param {FileScan} scan */
const readsEnvironment = ({ environment, testSwitches }) =>
  environment.length + testSwitches.length > 0;

/** The code files of every packed tarball in a directory. @param {string} directory @returns {ReadonlyArray<Artifact>} */
const tarballArtifacts = (directory) =>
  readdirSync(directory)
    .filter((name) => name.endsWith(".tgz"))
    .toSorted()
    .flatMap((name) =>
      inspectNpmTarball(join(directory, name)).entries.flatMap((entry) =>
        entry.type === "file" && entry.body !== undefined
          ? [{ body: entry.body, label: `${name}:${entry.path}` }]
          : [],
      ),
    );

/** @param {string} path @returns {ReadonlyArray<string>} */
const filesUnder = (path) =>
  statSync(path).isDirectory()
    ? readdirSync(path).flatMap((name) => filesUnder(join(path, name)))
    : [path];

/** The files of a loose build output. @param {string} path @returns {ReadonlyArray<Artifact>} */
const looseArtifacts = (path) =>
  filesUnder(resolve(path)).map((file) => ({
    body: readFileSync(file),
    label: file,
  }));

/**
 * Scans every artifact and reports each file that reads an environment
 * variable, with the test switches that fail the release.
 * @param {ReadonlyArray<Artifact>} artifacts
 */
export const scanArtifacts = (artifacts) => {
  const files = artifacts.map(scanArtifact).filter(readsEnvironment);
  return {
    files,
    testSwitches: files.flatMap(({ label, testSwitches }) =>
      testSwitches.map((name) => ({ label, name })),
    ),
  };
};

/** Prints each file that reads the environment, then the verdict. @param {ReadonlyArray<Artifact>} artifacts */
const report = (artifacts) => {
  const { files, testSwitches } = scanArtifacts(artifacts);
  files.forEach(({ environment, label }) => {
    console.log(`${label}: ${environment.join(" ") || "-"}`);
  });
  console.log(
    `${String(artifacts.length)} files scanned, ${String(files.length)} read the environment, ${String(testSwitches.length)} test-switch reads.`,
  );
  testSwitches.forEach(({ label, name }) => {
    console.error(
      `Test switch ${name} in ${label}: build with MAIA_RELEASE_BUILD=1 and read it only behind the test-mode gate.`,
    );
  });
  if (testSwitches.length > 0) process.exitCode = 1;
};

const runCli = () => {
  const { values } = parseArgs({
    options: {
      directory: { type: "string" },
      path: { multiple: true, type: "string" },
    },
  });
  const artifacts = [
    ...(values.directory === undefined
      ? []
      : tarballArtifacts(values.directory)),
    ...(values.path ?? []).flatMap(looseArtifacts),
  ];
  if (artifacts.length === 0) {
    throw new Error("Pass the tarballs as --directory, or a build as --path.");
  }
  report(artifacts);
};

if (isDirectRun(import.meta.url)) runCli();
