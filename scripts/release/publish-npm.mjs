import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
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
 * Publishes the verified tarballs of one release to npm, without provenance,
 * with the token in the config file `NPM_CONFIG_USERCONFIG` names, from the
 * self-hosted pool; moving `latest` still goes through trusted publishing
 * (OIDC, no stored token) on a GitHub-hosted runner (D-276). It publishes
 * dependencies first, on the channel's dist-tag, then waits once, for all
 * packages at the same time, until the registry serves the same bytes with the
 * channel tag on them: npm can take up to twenty minutes to serve a version it
 * accepted. One budget from the script's start bounds every publish, registry
 * read and wait. `publish` never moves `latest`; the separate `latest`
 * command does, once the release has installed from npm and has its tag
 * (D-202). A stable, next or nightly
 * version never gets here: `publishedChannelOf` refuses it. A rerun skips a
 * version npm already holds with the same bytes once its channel tag names it
 * or a newer release, and fails on different bytes. It waits for a version npm
 * holds but does not serve yet, and checks its bytes before it publishes any
 * later package, which may depend on it.
 * @typedef {Readonly<{ id: string; tag: string; tarball: string }>} PublishStep
 * @typedef {Readonly<{ cwd: string; environment: Readonly<NodeJS.ProcessEnv> }>} NpmContext
 * @typedef {Readonly<{ now: () => number; sleep: (milliseconds: number) => Promise<void> }>} Clock
 * @typedef {Readonly<{ integrity: (id: string, version: string) => Promise<string>; tagged: (id: string, tag: string) => Promise<string> }>} Reads
 * @typedef {Readonly<{ integrity: (id: string, version: string, timeoutMilliseconds: number) => Promise<string>; tagged: (id: string, tag: string, timeoutMilliseconds: number) => Promise<string> }>} Lookups
 * @typedef {Readonly<{ expected: string; publishedAt: number; servedAt?: number; status: "held" | "published" | "served"; step: PublishStep }>} Pending
 * @typedef {Pending & Readonly<{ servedAt: number }>} Served
 * @typedef {Readonly<{ clock: Clock; deadline: number; reads: Reads; version: string }>} Wait
 * @typedef {Readonly<{ clock: Clock; lookups: Lookups; report: (line: string) => void; tagLatest: (spec: string) => Readonly<{ status: number; stderr: string }>; version: string }>} Latest
 * @typedef {Readonly<{ clock: Clock; deadline: number; lookups: Lookups; publish: (step: PublishStep, timeoutMilliseconds: number) => Readonly<{ status: number; stderr: string }>; report: (line: string) => void; version: string }>} Release
 */

export const minimumNpm = [11, 21, 0];
const registry = "https://registry.npmjs.org/";
export const pollMilliseconds = 10_000;
export const publishBudgetMilliseconds = 2_280_000;
export const publishCommandMilliseconds = 300_000;
export const registryReadMilliseconds = 15_000;
const latestWaitMilliseconds = 180_000;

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
 * The packages whose `latest` moves to `version`, which must be a canary.
 * @param {string} version
 */
export const latestPackages = (version) => {
  publishedChannelOf(version);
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

/** @param {string} version a canary version */
const channelOrder = (version) => {
  const { major, minor, patch, prerelease } = parseVersion(version);
  return [major, minor, patch, ...prerelease.slice(1).map(Number)];
};

/**
 * Whether `latest` moves from `current` to the canary `version`: unless it
 * already names that canary or a newer one, so a rerun of an older run never
 * takes it back. Any other tag, such as the nightly `latest` held before
 * D-202, gives way.
 * @param {string} current @param {string} version
 */
export const movesLatestForward = (current, version) => {
  if (current === "") return true;
  try {
    return (
      channelOf(current) !== "canary" ||
      !isAtLeast(channelOrder(current), channelOrder(version))
    );
  } catch {
    return true;
  }
};

/** @param {string} tarball */
const integrityOf = (tarball) =>
  `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;

/**
 * @param {NpmContext} context @param {ReadonlyArray<string>} arguments_
 * @param {number} [timeoutMilliseconds]
 */
const npm = ({ cwd, environment }, arguments_, timeoutMilliseconds) =>
  runCommand({
    arguments: [...arguments_, `--registry=${registry}`],
    command: "npm",
    cwd,
    environment,
    timeoutMilliseconds,
  });

/**
 * @param {unknown} value
 * @returns {value is Readonly<Record<string, unknown>>}
 */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The line to log when npm does not serve `path`, or "" when its CDN answers
 * as it did last time. A cached miss that outlives a publish shows as a hit
 * whose age keeps growing.
 * @param {string | undefined} previous the cache status last seen for `path`
 * @param {string} path @param {Readonly<{ get: (name: string) => string | null }>} headers
 */
export const missNote = (previous, path, headers) => {
  const status = headers.get("cf-cache-status") ?? "none";
  return status === previous
    ? ""
    : `npm does not serve ${path} yet (CDN ${status}, age ${headers.get("age") ?? "none"} s).`;
};

/** @type {Map<string, string>} */
const cacheStatusSeen = new Map();

/** @param {string} path @param {Readonly<{ get: (name: string) => string | null }>} headers */
const noteMiss = (path, headers) => {
  const line = missNote(cacheStatusSeen.get(path), path, headers);
  if (line === "") return;
  cacheStatusSeen.set(path, headers.get("cf-cache-status") ?? "none");
  process.stdout.write(`${line}\n`);
};

/**
 * Registry JSON from the per-version and dist-tag endpoints, which answer
 * fresh right after a publish; the full package document can lag minutes
 * behind its CDN cache. Undefined when the registry holds no such document.
 * @param {string} path @param {number} timeoutMilliseconds
 */
const registryJson = async (path, timeoutMilliseconds) => {
  const response = await globalThis.fetch(new URL(path, registry), {
    signal: globalThis.AbortSignal.timeout(timeoutMilliseconds),
  });
  if (response.status === 404) {
    noteMiss(path, response.headers);
    return;
  }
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
 * @param {number} [timeoutMilliseconds]
 */
const servedIntegrity = async (
  id,
  version,
  timeoutMilliseconds = registryReadMilliseconds,
) => {
  const manifest = await registryJson(
    `${packagePath(id)}/${version}`,
    timeoutMilliseconds,
  );
  const distribution = isRecord(manifest) ? manifest.dist : undefined;
  const integrity = isRecord(distribution) ? distribution.integrity : undefined;
  return typeof integrity === "string" ? integrity : "";
};

/**
 * The version one dist-tag names, or "" when the tag does not exist.
 * @param {string} id @param {string} tag
 * @param {number} [timeoutMilliseconds]
 */
const taggedVersion = async (
  id,
  tag,
  timeoutMilliseconds = registryReadMilliseconds,
) => {
  const tags = await registryJson(
    `-/package/${packagePath(id)}/dist-tags`,
    timeoutMilliseconds,
  );
  const version = isRecord(tags) ? tags[tag] : undefined;
  return typeof version === "string" ? version : "";
};

/** @type {Lookups} */
const npmLookups = { integrity: servedIntegrity, tagged: taggedVersion };

/**
 * Runs `run` on the system clock, whose time counts from the script's start.
 * When it ends or fails, the sleeps still pending stop, so a failed wait never
 * keeps the process open.
 * @template T
 * @param {(clock: Clock) => Promise<T>} run
 * @returns {Promise<T>}
 */
export const withSystemClock = async (run) => {
  const controller = new globalThis.AbortController();
  try {
    return await run({
      now: () => performance.now(),
      sleep: (milliseconds) =>
        delay(milliseconds, undefined, { signal: controller.signal }),
    });
  } finally {
    controller.abort();
  }
};

/**
 * Polls `read` every `pollMilliseconds` until `accept` takes its answer. Each
 * read and sleep first checks the deadline, so nothing starts after it.
 * @param {Readonly<{ accept: (value: string) => boolean; clock: Clock; deadline: number; read: () => Promise<string>; what: string }>} wait
 * @returns {Promise<void>}
 */
export const awaitServed = async (wait) => {
  const { accept, clock, deadline, read, what } = wait;
  if (deadline - clock.now() <= 0) throw new Error(`npm never served ${what}.`);
  if (accept(await read())) return;
  const remaining = Math.max(0, deadline - clock.now());
  await clock.sleep(Math.min(pollMilliseconds, remaining));
  await awaitServed(wait);
};

/**
 * The milliseconds one command or registry read may take: at most `cap`, and
 * never past the deadline, which it refuses once reached.
 * @param {Readonly<{ clock: Clock; deadline: number }>} budget
 * @param {number} cap @param {string} what
 */
export const timeAllowed = ({ clock, deadline }, cap, what) => {
  const remaining = Math.floor(deadline - clock.now());
  if (remaining < 1) {
    throw new Error(`The publish budget ran out before ${what}.`);
  }
  return Math.min(cap, remaining);
};

/**
 * Registry reads that each fit the time left.
 * @param {Release} release
 * @returns {Reads}
 */
const boundReads = (release) => {
  const { lookups } = release;
  const allowed = (/** @type {string} */ id) =>
    timeAllowed(release, registryReadMilliseconds, `reading ${id}`);
  return {
    integrity: (id, version) => lookups.integrity(id, version, allowed(id)),
    tagged: (id, tag) => lookups.tagged(id, tag, allowed(id)),
  };
};

/**
 * Whether `npm publish` failed because npm already holds the version, which
 * it does for minutes before the registry serves a version it accepted.
 * @param {string} stderr
 */
export const versionAlreadyHeld = (stderr) =>
  /\bE40[39]\b/u.test(stderr) &&
  /cannot publish over (?:the )?previously (?:staged\/)?published version/iu.test(
    stderr,
  );

/**
 * How `npm publish` ended: it published, or it found the version already held.
 * Any other failure throws npm's stderr.
 * @param {Readonly<{ status: number; stderr: string }>} result
 * @returns {"held" | "published"}
 */
export const publishOutcome = ({ status, stderr }) => {
  if (status === 0) return "published";
  if (versionAlreadyHeld(stderr)) return "held";
  throw new Error(stderr.trim());
};

/** @param {NpmContext} context @returns {Release["publish"]} */
const npmPublish = (context) => (step, timeoutMilliseconds) =>
  npm(
    context,
    [
      "publish",
      step.tarball,
      "--access",
      "public",
      "--ignore-scripts",
      "--provenance=false",
      "--tag",
      step.tag,
    ],
    timeoutMilliseconds,
  );

/**
 * Why a rerun may not skip a version npm already holds, or "" when it may:
 * the channel tag names it or a newer release of its channel.
 * @param {Readonly<{ channel: string; tagged: string; version: string }>} tags
 */
export const rerunTagProblem = ({ channel, tagged, version }) =>
  tagged === "" ||
  channelOf(tagged) !== channel ||
  !isAtLeast(channelOrder(tagged), channelOrder(version))
    ? `${channel} names ${tagged || "nothing"}, not ${version} or newer.`
    : "";

/**
 * Why a version npm lacks may not publish, or "" when it may: the channel tag
 * already names a newer release, which the publish would take back.
 * @param {Readonly<{ channel: string; tagged: string; version: string }>} tags
 */
export const publishTagProblem = ({ channel, tagged, version }) =>
  tagged !== "" &&
  channelOf(tagged) === channel &&
  !isAtLeast(channelOrder(version), channelOrder(tagged))
    ? `${channel} names ${tagged}, newer than ${version}; publishing would move it back.`
    : "";

/**
 * Checks the channel tag before a step; a failed read fails the step.
 * @param {Reads} reads @param {PublishStep} step
 * @param {Readonly<{ held: boolean; version: string }>} release
 */
const assertTags = async (reads, step, { held, version }) => {
  const tags = {
    channel: step.tag,
    tagged: await reads.tagged(step.id, step.tag),
    version,
  };
  const problem = held ? rerunTagProblem(tags) : publishTagProblem(tags);
  if (problem !== "") throw new Error(`${step.id}: ${problem}`);
};

/** @param {string} served @param {string} expected @param {string} spec */
const packedOrEmpty = (served, expected, spec) => {
  if (served !== "" && served !== expected) {
    throw new Error(`npm already holds ${spec} with other bytes.`);
  }
  return served;
};

/** @param {Release} release @param {PublishStep} step */
const publishOnce = (release, step) =>
  publishOutcome(
    release.publish(
      step,
      timeAllowed(release, publishCommandMilliseconds, `publishing ${step.id}`),
    ),
  );

/**
 * Publishes one tarball unless npm serves it already.
 * @param {Release} release @param {Reads} reads @param {PublishStep} step
 * @returns {Promise<Pending>}
 */
const publishStep = async (release, reads, step) => {
  const { clock, version } = release;
  const expected = integrityOf(step.tarball);
  const served = packedOrEmpty(
    await reads.integrity(step.id, version),
    expected,
    `${step.id}@${version}`,
  );
  await assertTags(reads, step, { held: served !== "", version });
  const status = served === "" ? publishOnce(release, step) : "served";
  return { expected, publishedAt: clock.now(), status, step };
};

/** @param {Wait} wait @param {Pending} pending */
const awaitIntegrity = ({ clock, deadline, reads, version }, pending) => {
  const { expected, step } = pending;
  const spec = `${step.id}@${version}`;
  return awaitServed({
    accept: (integrity) => integrity === expected,
    clock,
    deadline,
    read: async () =>
      packedOrEmpty(await reads.integrity(step.id, version), expected, spec),
    what: `${spec} with the packed integrity`,
  });
};

/**
 * Whether a channel tag has reached the version: it names the version after a
 * publish, or it names the version or a newer release when npm already held it.
 * @param {Pending} pending @param {string} version
 * @returns {(tagged: string) => boolean}
 */
const tagReached =
  ({ status, step }, version) =>
  (tagged) =>
    status === "held"
      ? rerunTagProblem({ channel: step.tag, tagged, version }) === ""
      : tagged === version;

/** @param {Wait} wait @param {Pending} pending */
const awaitTag = ({ clock, deadline, reads, version }, pending) =>
  awaitServed({
    accept: tagReached(pending, version),
    clock,
    deadline,
    read: () => reads.tagged(pending.step.id, pending.step.tag),
    what: `${pending.step.id} ${pending.step.tag} on ${version}`,
  });

/**
 * Waits until npm serves the packed integrity of a published version, and
 * notes when it did.
 * @param {Wait} wait @param {Pending} pending
 * @returns {Promise<Served>}
 */
const awaitBytes = async (wait, pending) => {
  const { servedAt } = pending;
  if (servedAt !== undefined) return { ...pending, servedAt };
  await awaitIntegrity(wait, pending);
  return { ...pending, servedAt: wait.clock.now() };
};

/**
 * Waits until npm serves one published version with the packed integrity and
 * its channel tag, and returns its report line.
 * @param {Wait} wait @param {Pending} pending
 */
export const settleStep = async (wait, pending) => {
  const { status, step } = pending;
  const spec = `${step.id}@${wait.version}`;
  if (status === "served") return `${spec}: already published`;
  const { publishedAt, servedAt } = await awaitBytes(wait, pending);
  await awaitTag(wait, pending);
  const seconds = Math.round((servedAt - publishedAt) / 1000);
  const held = status === "held" ? ", npm already held it" : "";
  return `${spec}: on ${step.tag}, served after ${String(seconds)} s${held}`;
};

/**
 * Checks the bytes npm serves for every held package, so a later package that
 * may depend on one is never published against bytes that are not ours.
 * @param {Wait} wait @param {ReadonlyArray<Pending>} published
 */
const verifyHeld = (wait, published) =>
  Promise.all(
    published.map(async (pending) =>
      pending.status === "held" ? awaitBytes(wait, pending) : pending,
    ),
  );

/**
 * Publishes every step in order, then waits for every package at once, so the
 * wait follows the slowest package instead of their sum. Before a step
 * publishes, it checks the bytes of every held package. One deadline covers
 * the whole run.
 * @param {Release} release @param {ReadonlyArray<PublishStep>} steps
 */
export const publishRelease = async (release, steps) => {
  const { clock, deadline, report, version } = release;
  const reads = boundReads(release);
  const wait = { clock, deadline, reads, version };
  const published = await steps.reduce(
    async (previous, step) => [
      ...(await verifyHeld(wait, await previous)),
      await publishStep(release, reads, step),
    ],
    Promise.resolve(/** @type {ReadonlyArray<Pending>} */ ([])),
  );
  await Promise.all(
    published.map(async (pending) => {
      report(await settleStep(wait, pending));
    }),
  );
};

/**
 * Moves `latest` of one package to the canary `version`, which npm must
 * already serve, unless it names that canary or a newer one.
 * @param {Latest} latest @param {string} id
 */
const latestStep = async (latest, id) => {
  const { clock, lookups, tagLatest, version } = latest;
  const spec = `${id}@${version}`;
  if ((await lookups.integrity(id, version, registryReadMilliseconds)) === "") {
    throw new Error(`npm does not serve ${spec}; publish it first.`);
  }
  const current = await lookups.tagged(id, "latest", registryReadMilliseconds);
  if (!movesLatestForward(current, version)) {
    return `${spec}: latest stays on ${current}`;
  }
  const moved = tagLatest(spec);
  if (moved.status !== 0) {
    throw new Error(
      `${moved.stderr.trim()}\nMoving latest through OIDC needs dist-tag changes allowed on the package's npm trusted publisher.`,
    );
  }
  await awaitServed({
    accept: (tagged) => tagged === version,
    clock,
    deadline: clock.now() + latestWaitMilliseconds,
    read: () => lookups.tagged(id, "latest", registryReadMilliseconds),
    what: `${id} latest on ${version}`,
  });
  return `${spec}: now latest`;
};

/**
 * Moves `latest` of every public package to the canary `latest.version`, one
 * package at a time. A failure stops there: the packages after it keep their
 * `latest`, and a rerun moves the rest.
 * @param {Latest} latest
 */
export const latestRelease = async (latest) => {
  await latestPackages(latest.version).reduce(async (previous, id) => {
    await previous;
    latest.report(await latestStep(latest, id));
  }, Promise.resolve());
};

const callerConfigVariable = "NPM_CONFIG_USERCONFIG";
const registryTokenPrefix = "//registry.npmjs.org/:_authToken=";

/**
 * The registry token line of a caller's npm config, the one line the private
 * config takes from it: the caller's file cannot change the registry or turn
 * provenance on. Lines split where npm's own parser splits them (any run of
 * CR and LF), so no other line rides along after a bare CR. A config without
 * a token is an error, so a publish never starts without the credential its
 * caller meant to give; a token outside the registry token alphabet is one
 * too, and neither error repeats the value.
 * @param {string} callerConfig
 */
export const registryTokenLine = (callerConfig) => {
  const line = callerConfig
    .split(/[\r\n]+/u)
    .find(
      (candidate) =>
        candidate.startsWith(registryTokenPrefix) &&
        candidate.length > registryTokenPrefix.length,
    );
  if (line === undefined) {
    throw new Error("The npm config in NPM_CONFIG_USERCONFIG holds no token.");
  }
  if (!/^[A-Za-z0-9_-]+$/u.test(line.slice(registryTokenPrefix.length))) {
    throw new Error(
      "The npm token in NPM_CONFIG_USERCONFIG has characters a registry token never has.",
    );
  }
  return `${line}\n`;
};

/**
 * The private user config for one publish: the registry and no provenance.
 * With no `tokenLine`, it holds no credential and npm trusted publishing
 * (OIDC) is the way in (D-276); the publish job passes the token line of the
 * file that holds its environment-scoped token.
 * @param {string} [tokenLine]
 */
export const publishUserConfig = (tokenLine = "") =>
  `registry=${registry}\nprovenance=false\n${tokenLine}`;

/** Refuses an npm credential in this process's environment. */
const refuseAmbientCredentials = () => {
  const found = ambientCredentials(process.env);
  if (found.length > 0) {
    throw new Error(
      `npm credentials in the environment are forbidden: ${found.join(", ")}.`,
    );
  }
};

/**
 * npm configured from a private directory, so no stray `.npmrc` around the
 * working directory applies. The token reaches npm as a line of the file
 * `NPM_CONFIG_USERCONFIG` names, never through the environment; without that
 * file the config holds no credential and OIDC is the way in.
 * @returns {NpmContext}
 */
const publishContext = () => {
  refuseAmbientCredentials();
  const callerConfig = process.env[callerConfigVariable];
  const tokenLine =
    callerConfig === undefined
      ? ""
      : registryTokenLine(readFileSync(callerConfig, "utf8"));
  const cwd = mkdtempSync(join(tmpdir(), "maia-publish-"));
  // The private config goes when the script exits.
  process.once("exit", () => {
    rmSync(cwd, { force: true, recursive: true });
  });
  const userConfig = join(cwd, "user.npmrc");
  const globalConfig = join(cwd, "global.npmrc");
  writeFileSync(userConfig, publishUserConfig(tokenLine), { mode: 0o600 });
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

/** @param {string} version */
const latestCommand = async (version) => {
  latestPackages(version); // refuses a version that is not a canary before npm runs
  const context = publishContext();
  await withSystemClock((clock) =>
    latestRelease({
      clock,
      lookups: npmLookups,
      report: (line) => {
        process.stdout.write(`${line}\n`);
      },
      tagLatest: (spec) => npm(context, ["dist-tag", "add", spec, "latest"]),
      version,
    }),
  );
};

/** @param {string} directory @param {string} version */
const publishCommand = async (directory, version) => {
  const steps = publishSteps({
    directory,
    packages: verifyNpmTarballs({ directory, version }),
    version,
  });
  const context = publishContext();
  await withSystemClock((clock) =>
    publishRelease(
      {
        clock,
        deadline: publishBudgetMilliseconds,
        lookups: npmLookups,
        publish: npmPublish(context),
        report: (line) => {
          process.stdout.write(`${line}\n`);
        },
        version,
      },
      steps,
    ),
  );
};

/**
 * @param {string | undefined} command
 * @param {Readonly<{ directory?: string; version?: string }>} values
 */
const runCommandLine = async (command, { directory, version }) => {
  if (version === undefined) throw new Error("Expected --version.");
  if (command === "latest") return latestCommand(version);
  if (command !== "publish" || directory === undefined) {
    throw new Error(
      "Usage: publish-npm.mjs publish --directory D --version V | latest --version V",
    );
  }
  return publishCommand(directory, version);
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
