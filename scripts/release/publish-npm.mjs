import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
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
 * version npm already holds with the same bytes once its channel tag names
 * it or a newer release, and fails on different bytes.
 * @typedef {Readonly<{ id: string; tag: string; tarball: string }>} PublishStep
 * @typedef {Readonly<{ cwd: string; environment: Readonly<NodeJS.ProcessEnv> }>} NpmContext
 */

export const minimumNpm = [11, 21, 0];
const registry = "https://registry.npmjs.org/";
const pollAttempts = 90;
const pollMilliseconds = 2000;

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

/** @param {string} version a canary or nightly version */
const channelOrder = (version) => {
  const { major, minor, patch, prerelease } = parseVersion(version);
  return [major, minor, patch, ...prerelease.slice(1).map(Number)];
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
  return isAtLeast(channelOrder(version), channelOrder(current));
};

/** @param {string} tarball */
const integrityOf = (tarball) =>
  `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;

/** @param {NpmContext} context @param {ReadonlyArray<string>} arguments_ */
const npm = ({ cwd, environment }, arguments_) =>
  runCommand({
    arguments: [...arguments_, `--registry=${registry}`],
    command: "npm",
    cwd,
    environment,
  });

/**
 * @param {unknown} value
 * @returns {value is Readonly<Record<string, unknown>>}
 */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Registry JSON from the per-version and dist-tag endpoints, which answer
 * fresh right after a publish; the full package document can lag minutes
 * behind its CDN cache. Undefined when the registry holds no such document.
 * @param {string} path
 */
const registryJson = async (path) => {
  const response = await globalThis.fetch(new URL(path, registry), {
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return;
  if (!response.ok) {
    throw new Error(`npm answered ${String(response.status)} for ${path}.`);
  }
  return /** @type {unknown} */ (await response.json());
};

/** @param {string} id */
const packagePath = (id) => id.replace("/", "%2f");

/**
 * The integrity npm serves for one version, or "" before it holds it.
 * @param {string} id @param {string} version
 */
const servedIntegrity = async (id, version) => {
  const manifest = await registryJson(`${packagePath(id)}/${version}`);
  const distribution = isRecord(manifest) ? manifest.dist : undefined;
  const integrity = isRecord(distribution) ? distribution.integrity : undefined;
  return typeof integrity === "string" ? integrity : "";
};

/**
 * The version one dist-tag names, or "" when the tag does not exist.
 * @param {string} id @param {string} tag
 */
const taggedVersion = async (id, tag) => {
  const tags = await registryJson(`-/package/${packagePath(id)}/dist-tags`);
  const version = isRecord(tags) ? tags[tag] : undefined;
  return typeof version === "string" ? version : "";
};

/**
 * Waits until `read` returns `expected`.
 * @param {() => Promise<string>} read @param {string} expected @param {string} what
 */
const awaitServed = async (read, expected, what) => {
  const attempt = async (/** @type {number} */ left) => {
    if ((await read()) === expected) return;
    if (left === 0) throw new Error(`npm never served ${what}.`);
    await delay(pollMilliseconds);
    await attempt(left - 1);
  };
  await attempt(pollAttempts);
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

/**
 * Why a rerun may not skip a version npm already holds, or "" when it may:
 * the channel tag names it or a newer release of its channel, and `latest`
 * never names a canary.
 * @param {Readonly<{ channel: string; latest: string; tagged: string; version: string }>} tags
 */
export const rerunTagProblem = ({ channel, latest, tagged, version }) => {
  if (
    tagged === "" ||
    channelOf(tagged) !== channel ||
    !isAtLeast(channelOrder(tagged), channelOrder(version))
  ) {
    return `${channel} names ${tagged || "nothing"}, not ${version} or newer.`;
  }
  return channel === "canary" && latest === version
    ? `latest names the canary ${version}.`
    : "";
};

/** @param {PublishStep} step @param {string} version */
const assertRerunTags = async (step, version) => {
  const problem = rerunTagProblem({
    channel: step.tag,
    latest: await taggedVersion(step.id, "latest"),
    tagged: await taggedVersion(step.id, step.tag),
    version,
  });
  if (problem !== "") throw new Error(`${step.id}: ${problem}`);
};

/** @param {NpmContext} context @param {PublishStep} step @param {string} version */
const publishStep = async (context, step, version) => {
  const spec = `${step.id}@${version}`;
  const expected = integrityOf(step.tarball);
  const served = await servedIntegrity(step.id, version);
  if (served !== "" && served !== expected) {
    throw new Error(`npm already holds ${spec} with other bytes.`);
  }
  if (served !== "") {
    await assertRerunTags(step, version);
    return `${spec}: already published`;
  }
  publishTarball(context, step);
  await awaitServed(
    () => servedIntegrity(step.id, version),
    expected,
    `${spec} with the packed integrity`,
  );
  await awaitServed(
    () => taggedVersion(step.id, step.tag),
    version,
    `${step.id} ${step.tag} on ${version}`,
  );
  if ((await taggedVersion(step.id, "latest")) === version) {
    throw new Error(`Publishing ${spec} moved latest to it.`);
  }
  return `${spec}: on ${step.tag}`;
};

/** @param {NpmContext} context @param {string} id @param {string} version */
const promoteStep = async (context, id, version) => {
  const spec = `${id}@${version}`;
  if ((await servedIntegrity(id, version)) === "") {
    throw new Error(`npm does not serve ${spec}; publish it first.`);
  }
  const current = await taggedVersion(id, "latest");
  if (!movesLatestForward(current, version)) {
    return `${spec}: latest stays on ${current}`;
  }
  const moved = npm(context, ["dist-tag", "add", spec, "latest"]);
  if (moved.status !== 0) {
    throw new Error(
      `${moved.stderr.trim()}\nMoving latest through OIDC needs dist-tag changes allowed on the package's npm trusted publisher.`,
    );
  }
  await awaitServed(
    () => taggedVersion(id, "latest"),
    version,
    `${id} latest on ${version}`,
  );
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
const runCommandLine = async (command, { directory, version }) => {
  if (version === undefined) throw new Error("Expected --version.");
  if (command === "promote") {
    const ids = promotedPackages(version);
    const context = oidcContext();
    await ids.reduce(async (previous, id) => {
      await previous;
      process.stdout.write(`${await promoteStep(context, id, version)}\n`);
    }, Promise.resolve());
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
  await steps.reduce(async (previous, step) => {
    await previous;
    process.stdout.write(`${await publishStep(context, step, version)}\n`);
  }, Promise.resolve());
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
    await runCommandLine(positionals[0], values);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
