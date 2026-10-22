import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

import {
  ambientCredentials,
  RELEASE_PACKAGES,
  verifyNpmTarballs,
} from "./npm-packages.mjs";
import { channelOf, parseVersion, publishedChannelOf } from "./version.mjs";

/**
 * Publishes the verified tarballs of one release to npm through trusted
 * publishing (OIDC, no stored token), dependencies first, on the channel's
 * dist-tag, and checks the registry serves the same bytes without `latest`
 * pointing at them. After the release installs from npm and gets its tag,
 * `promote` moves `latest` to a nightly, as the owner chose while no stable
 * release exists; a canary never moves it. A stable or next version never
 * gets here: `publishedChannelOf` refuses it (D-132). A rerun skips a
 * version npm already holds with the same bytes and fails on different ones.
 * @typedef {Readonly<{ id: string; tag: string; tarball: string }>} PublishStep
 * @typedef {Readonly<{ cwd: string; environment: Readonly<NodeJS.ProcessEnv> }>} NpmContext
 */

export const minimumNpm = [11, 21, 0];
const registry = "https://registry.npmjs.org/";
const pollAttempts = 36;
const pollMilliseconds = 5000;

/**
 * The publish steps for verified packages, in their publishing order.
 * @param {Readonly<{ directory: string; packages: ReadonlyArray<{ file: string; id: string }>; version: string }>} input
 * @returns {ReadonlyArray<PublishStep>}
 */
export const publishSteps = ({ directory, packages, version }) => {
  const channel = publishedChannelOf(version);
  return packages.map(({ file, id }) => ({
    id,
    tag: channel,
    tarball: join(resolve(directory), file),
  }));
};

/**
 * The packages whose `latest` moves to `version`, which must be a nightly.
 * @param {string} version
 */
export const promotedPackages = (version) => {
  if (publishedChannelOf(version) !== "nightly") {
    throw new TypeError(
      `${version} is not a nightly; only a nightly moves latest.`,
    );
  }
  return RELEASE_PACKAGES.map(({ id }) => id);
};

/**
 * Whether `parts` reaches `floor`, compared number by number.
 * @param {ReadonlyArray<number>} parts @param {ReadonlyArray<number>} floor
 */
const isAtLeast = (parts, floor) => {
  const index = floor.findIndex((part, position) => parts[position] !== part);
  return index === -1 || (parts[index] ?? 0) > (floor[index] ?? 0);
};

/** @param {string} version an `npm --version` output */
export const movesTagsOverOidc = (version) =>
  isAtLeast(version.trim().split(".").map(Number), minimumNpm);

/** @param {string} version a nightly version */
const nightlyOrder = (version) => {
  const { major, minor, patch, prerelease } = parseVersion(version);
  return [major, minor, patch, Number(prerelease[1]), Number(prerelease[2])];
};

/**
 * Whether `latest` may move from `current` to the nightly `version`: from
 * nothing or a canary, or forward from an older nightly, so a rerun of an
 * older run never takes it back. A stable or next release keeps it.
 * @param {string} current @param {string} version
 */
export const movesLatestForward = (current, version) => {
  const channel = current === "" ? "canary" : channelOf(current);
  if (channel !== "nightly") return channel === "canary";
  publishedChannelOf(current);
  return isAtLeast(nightlyOrder(version), nightlyOrder(current));
};

/** @param {string} tarball */
const integrityOf = (tarball) =>
  `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;

/** @param {number} milliseconds */
const sleep = (milliseconds) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
};

/** @param {NpmContext} context @param {ReadonlyArray<string>} arguments_ */
const npm = ({ cwd, environment }, arguments_) =>
  runCommand({
    arguments: [...arguments_, `--registry=${registry}`],
    command: "npm",
    cwd,
    environment,
  });

/**
 * A field npm serves for a package spec, or "" when it has none yet.
 * @param {NpmContext} context @param {string} spec @param {string} field
 */
const view = (context, spec, field) => {
  const result = npm(context, ["view", spec, field, "--json"]);
  if (result.status !== 0 || result.stdout.trim() === "") return "";
  const value = /** @type {unknown} */ (JSON.parse(result.stdout));
  return typeof value === "string" ? value : "";
};

/**
 * Waits until npm serves `expected` for the field.
 * @param {NpmContext} context
 * @param {Readonly<{ expected: string; field: string; spec: string }>} wanted
 */
const awaitView = (context, { expected, field, spec }) => {
  const attempt = (/** @type {number} */ left) => {
    if (view(context, spec, field) === expected) return;
    if (left === 0)
      throw new Error(`npm never served ${spec} ${field} ${expected}.`);
    sleep(pollMilliseconds);
    attempt(left - 1);
  };
  attempt(pollAttempts);
};

/** @param {NpmContext} context @param {PublishStep} step */
const publishTarball = (context, step) => {
  const published = npm(context, [
    "publish",
    step.tarball,
    "--access",
    "public",
    "--ignore-scripts",
    "--provenance=false",
    "--tag",
    step.tag,
  ]);
  if (published.status !== 0) throw new Error(published.stderr.trim());
};

/** @param {NpmContext} context @param {PublishStep} step @param {string} version */
const publishStep = (context, step, version) => {
  const spec = `${step.id}@${version}`;
  const expected = integrityOf(step.tarball);
  const served = view(context, spec, "dist.integrity");
  if (served !== "" && served !== expected) {
    throw new Error(`npm already holds ${spec} with other bytes.`);
  }
  if (served === "") publishTarball(context, step);
  awaitView(context, { expected, field: "dist.integrity", spec });
  awaitView(context, {
    expected: version,
    field: `dist-tags.${step.tag}`,
    spec: step.id,
  });
  if (view(context, step.id, "dist-tags.latest") === version) {
    throw new Error(`Publishing ${spec} moved latest to it.`);
  }
  return `${spec}: on ${step.tag}`;
};

/** @param {NpmContext} context @param {string} id @param {string} version */
const promoteStep = (context, id, version) => {
  const spec = `${id}@${version}`;
  if (view(context, spec, "version") !== version) {
    throw new Error(`npm does not serve ${spec}; publish it first.`);
  }
  const read = npm(context, ["view", id, "dist-tags.latest", "--json"]);
  if (read.status !== 0) {
    throw new Error(
      read.stderr.trim() ||
        `npm view ${id} dist-tags.latest exited ${String(read.status)}.`,
    );
  }
  const current =
    read.stdout.trim() === "" ? "" : String(JSON.parse(read.stdout));
  if (!movesLatestForward(current, version)) {
    return `${spec}: latest stays on ${current}`;
  }
  const moved = npm(context, ["dist-tag", "add", spec, "latest"]);
  if (moved.status !== 0) {
    throw new Error(
      `${moved.stderr.trim()}\nMoving latest through OIDC needs dist-tag changes allowed on the package's npm trusted publisher.`,
    );
  }
  awaitView(context, {
    expected: version,
    field: "dist-tags.latest",
    spec: id,
  });
  return `${spec}: now latest`;
};

/**
 * npm configured from a private directory that holds no credential, so OIDC
 * is the way in and no stray `.npmrc` around the working directory applies.
 * @returns {NpmContext}
 */
const oidcContext = () => {
  const found = ambientCredentials(process.env);
  if (found.length > 0) {
    throw new Error(
      `npm credentials in the environment are forbidden: ${found.join(", ")}.`,
    );
  }
  const cwd = mkdtempSync(join(tmpdir(), "maia-publish-"));
  const userConfig = join(cwd, "user.npmrc");
  const globalConfig = join(cwd, "global.npmrc");
  writeFileSync(userConfig, `registry=${registry}\nprovenance=false\n`, {
    mode: 0o600,
  });
  writeFileSync(globalConfig, "", { mode: 0o600 });
  const context = {
    cwd,
    environment: {
      ["NPM_CONFIG_GLOBALCONFIG"]: globalConfig,
      ["NPM_CONFIG_USERCONFIG"]: userConfig,
    },
  };
  const npmVersion = npm(context, ["--version"]).stdout;
  if (!movesTagsOverOidc(npmVersion)) {
    throw new Error(
      `npm ${npmVersion.trim()} cannot move dist-tags over OIDC; install npm ${minimumNpm.join(".")} or later.`,
    );
  }
  return context;
};

/**
 * @param {string | undefined} command
 * @param {Readonly<{ directory?: string; version?: string }>} values
 */
const runCommandLine = (command, { directory, version }) => {
  if (version === undefined) throw new Error("Expected --version.");
  if (command === "promote") {
    const ids = promotedPackages(version);
    const context = oidcContext();
    ids.forEach((id) => {
      process.stdout.write(`${promoteStep(context, id, version)}\n`);
    });
    return;
  }
  if (command !== "publish" || directory === undefined) {
    throw new Error(
      "Usage: publish-npm.mjs publish --directory D --version V | promote --version V",
    );
  }
  const steps = publishSteps({
    directory,
    packages: verifyNpmTarballs({ directory, version }),
    version,
  });
  const context = oidcContext();
  steps.forEach((step) => {
    process.stdout.write(`${publishStep(context, step, version)}\n`);
  });
};

if (isDirectRun(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        directory: { type: "string" },
        version: { type: "string" },
      },
    });
    process.chdir(repositoryRoot);
    runCommandLine(positionals[0], values);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
