import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runCommand } from "../../lib/process.mjs";
import {
  ambientCredentials,
  RELEASE_PACKAGES,
  verifyNpmTarballs,
} from "../npm-packages.mjs";

import { channelOf, parseVersion, publishedChannelOf } from "./version.mjs";

/**
 * Publishes the verified tarballs of one release to npm, without provenance,
 * through trusted publishing (OIDC, no stored token), which npm accepts from a
 * GitHub-hosted runner alone (D-276). `publish` writes: dependencies first,
 * under the `staged` dist-tag, never the channel's, and it does not wait for
 * npm to serve them. `served` waits, for all packages at the same time, until
 * the registry serves the same bytes: npm can take up to twenty minutes to
 * serve a version it accepted. It needs no credential and no npm, so it runs in
 * a job of its own and the publish job lasts as long as the writes. Each
 * command has one budget from its start, which bounds every publish, registry
 * read and wait. The channel tag moves once the release has installed
 * from npm and has its tag and GitHub release: the `canary` command moves it
 * for every public package in one batch, then `latest` does the same for
 * `latest` (D-202), and `aligned` fails unless `canary` names one version for
 * every package and `latest` names it too. Until then `canary` keeps the
 * previous release for every package, so an install from it never mixes two
 * releases. A stable, next or nightly version never gets here:
 * `publishedChannelOf` refuses it. A rerun skips a version npm already holds
 * with the same bytes, and fails on different bytes. It waits for a version
 * npm holds but does not serve yet, and checks its bytes before it publishes
 * any later package, which may depend on it.
 * @typedef {Readonly<{ id: string; tag: string; tarball: string }>} PublishStep
 * @typedef {Readonly<{ cwd: string; environment: Readonly<NodeJS.ProcessEnv> }>} NpmContext
 * @typedef {Readonly<{ now: () => number; sleep: (milliseconds: number) => Promise<void> }>} Clock
 * @typedef {Readonly<{ integrity: (id: string, version: string) => Promise<string>; tagged: (id: string, tag: string) => Promise<string> }>} Reads
 * @typedef {Readonly<{ integrity: (id: string, version: string, timeoutMilliseconds: number) => Promise<string>; tagged: (id: string, tag: string, timeoutMilliseconds: number) => Promise<string> }>} Lookups
 * @typedef {Readonly<{ expected: string; step: PublishStep }>} Packed
 * @typedef {Packed & Readonly<{ status: "held" | "published" | "served" }>} Pending
 * @typedef {Readonly<{ clock: Clock; deadline: number; reads: Reads; version: string }>} Wait
 * @typedef {Readonly<{ addTag: (spec: string, tag: string) => Readonly<{ status: number; stderr: string }>; clock: Clock; lookups: Lookups; report: (line: string) => void; tag: MovedTag; version: string }>} TagMove
 * @typedef {"canary" | "latest"} MovedTag
 * @typedef {Readonly<{ id: string; previous: string }>} TagState
 * @typedef {Readonly<{ clock: Clock; deadline: number; lookups: Lookups; report: (line: string) => void; version: string }>} Served
 * @typedef {Served & Readonly<{ publish: (step: PublishStep, timeoutMilliseconds: number) => Readonly<{ status: number; stderr: string }> }>} Release
 */

export const minimumNpm = [11, 21, 0];
const registry = "https://registry.npmjs.org/";
export const pollMilliseconds = 10_000;
export const publishBudgetMilliseconds = 540_000;
export const servedBudgetMilliseconds = 2_280_000;
export const publishCommandMilliseconds = 300_000;
export const registryReadMilliseconds = 15_000;
const tagWaitMilliseconds = 180_000;
export const alignedWaitMilliseconds = 60_000;

/**
 * The dist-tag every package publishes under. It names the newest version npm
 * accepted, which may not have installed or have a release yet, so no install
 * line uses it; the channel tag moves to the version later.
 */
export const stagingTag = "staged";

/**
 * The publish steps for verified packages, in their publishing order. `tag` is
 * the channel tag the release later moves, which the publish guards but does
 * not write.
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
 * The packages whose `canary` and `latest` move to `version`, which must be a
 * canary.
 * @param {string} version
 */
export const tagPackages = (version) => {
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
 * Whether a tag moves from `current` to the canary `version`: unless it
 * already names that canary or a newer one, so a rerun of an older run never
 * takes it back. Any other version, such as the nightly `latest` held before
 * D-202, gives way.
 * @param {string} current @param {string} version
 */
export const movesTagForward = (current, version) => {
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
const packagePath = (id) => id.replaceAll("/", "%2f");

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
 * Every dist-tag of one package, from one registry answer; empty when the
 * registry holds no such package.
 * @param {string} id @param {number} [timeoutMilliseconds]
 * @returns {Promise<Readonly<Record<string, unknown>>>}
 */
const registryTagsOf = async (
  id,
  timeoutMilliseconds = registryReadMilliseconds,
) => {
  const tags = await registryJson(
    `-/package/${packagePath(id)}/dist-tags`,
    timeoutMilliseconds,
  );
  return isRecord(tags) ? tags : {};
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
  const tags = await registryTagsOf(id, timeoutMilliseconds);
  const version = tags[tag];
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
    throw new Error(`The budget ran out before ${what}.`);
  }
  return Math.min(cap, remaining);
};

/**
 * Registry reads that each fit the time left.
 * @param {Served} release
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

/**
 * The `npm publish` arguments for one step: under the staging tag, never the
 * channel tag, which moves once the release installs.
 * @param {PublishStep} step
 */
export const publishArguments = (step) => [
  "publish",
  step.tarball,
  "--access",
  "public",
  "--ignore-scripts",
  "--provenance=false",
  "--tag",
  stagingTag,
];

/** @param {NpmContext} context @returns {Release["publish"]} */
const npmPublish = (context) => (step, timeoutMilliseconds) =>
  npm(context, publishArguments(step), timeoutMilliseconds);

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

const outcomeWords = {
  held: "npm already held it",
  published: "published",
  served: "already published",
};

/**
 * When the channel tag already names a newer release, never publish: skip when
 * npm already serves this version with the packed bytes.
 * @param {Reads} reads @param {PublishStep} step
 * @param {Readonly<{ expected: string; problem: string; version: string }>} check
 * @returns {Promise<"served">}
 */
const verifyUnderNewerTag = async (
  reads,
  step,
  { expected, problem, version },
) => {
  const served = packedOrEmpty(
    await reads.integrity(step.id, version),
    expected,
    `${step.id}@${version}`,
  );
  if (served === "") throw new Error(`${step.id}: ${problem}`);
  return "served";
};

/**
 * Publishes one tarball directly, reading its version document after npm
 * reports that the version is already held (E403/E409).
 * @param {Release} release @param {Reads} reads @param {Packed} packed
 * @returns {Promise<"held" | "published" | "served">}
 */
const publishOrVerifyHeld = async (release, reads, { expected, step }) => {
  if (publishOnce(release, step) === "published") return "published";
  const served = packedOrEmpty(
    await reads.integrity(step.id, release.version),
    expected,
    `${step.id}@${release.version}`,
  );
  return served === "" ? "held" : "served";
};

/**
 * Publishes one tarball without reading its version document first, so npm's
 * CDN never caches a pre-publish 404. A newer channel tag or a held publish
 * reads the version document to verify an idempotent rerun.
 * @param {Release} release @param {Reads} reads @param {PublishStep} step
 * @returns {Promise<Pending>}
 */
const publishStep = async (release, reads, step) => {
  const { report, version } = release;
  const spec = `${step.id}@${version}`;
  const expected = integrityOf(step.tarball);
  const tagged = await reads.tagged(step.id, step.tag);
  const problem = publishTagProblem({ channel: step.tag, tagged, version });
  const status =
    problem === ""
      ? await publishOrVerifyHeld(release, reads, { expected, step })
      : await verifyUnderNewerTag(reads, step, { expected, problem, version });
  report(`${spec}: ${outcomeWords[status]}`);
  return { expected, status, step };
};

/** @param {Wait} wait @param {Packed} packed */
const awaitIntegrity = ({ clock, deadline, reads, version }, packed) => {
  const { expected, step } = packed;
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
 * Waits until npm serves one version of the release with the packed integrity,
 * and returns its report line. Other bytes fail at once. It reads no tag: the
 * channel tag moves after the release installs.
 * @param {Wait} wait @param {Packed} packed
 */
export const servedStep = async (wait, packed) => {
  const { clock, version } = wait;
  const start = clock.now();
  await awaitIntegrity(wait, packed);
  const seconds = Math.round((clock.now() - start) / 1000);
  return `${packed.step.id}@${version}: served after ${String(seconds)} s`;
};

/**
 * Waits for every package of a published release at once, so the wait follows
 * the slowest package instead of their sum.
 * @param {Served} served @param {ReadonlyArray<PublishStep>} steps
 */
export const servedRelease = async (served, steps) => {
  const { clock, deadline, report, version } = served;
  const wait = { clock, deadline, reads: boundReads(served), version };
  await Promise.all(
    steps.map(async (step) => {
      const packed = { expected: integrityOf(step.tarball), step };
      report(await servedStep(wait, packed));
    }),
  );
};

/**
 * Checks the bytes npm serves for every held package, so a later package that
 * may depend on one is never published against bytes that are not ours.
 * @param {Wait} wait @param {ReadonlyArray<Pending>} published
 * @returns {Promise<ReadonlyArray<Pending>>}
 */
const verifyHeld = (wait, published) =>
  Promise.all(
    published.map(async (pending) => {
      if (pending.status !== "held") return pending;
      await awaitIntegrity(wait, pending);
      return { ...pending, status: "served" };
    }),
  );

/**
 * Publishes every step in order and waits for none of them: `servedRelease`
 * does, in the job after. Before a step publishes, it checks the bytes of
 * every held package. One deadline covers the whole run.
 * @param {Release} release @param {ReadonlyArray<PublishStep>} steps
 */
export const publishRelease = async (release, steps) => {
  const { clock, deadline, version } = release;
  const reads = boundReads(release);
  const wait = { clock, deadline, reads, version };
  await steps.reduce(
    async (previous, step) => [
      ...(await verifyHeld(wait, await previous)),
      await publishStep(release, reads, step),
    ],
    Promise.resolve(/** @type {ReadonlyArray<Pending>} */ ([])),
  );
};

/**
 * Reads, for every public package, that npm serves `version` and what `tag`
 * names now. Every read comes before the first move, so a failed read or a
 * version npm does not serve moves nothing.
 * @param {TagMove} move
 * @returns {Promise<ReadonlyArray<TagState>>}
 */
const tagStates = ({ lookups, tag, version }) =>
  Promise.all(
    tagPackages(version).map(async (id) => {
      const spec = `${id}@${version}`;
      if (
        (await lookups.integrity(id, version, registryReadMilliseconds)) === ""
      ) {
        throw new Error(`npm does not serve ${spec}; publish it first.`);
      }
      return {
        id,
        previous: await lookups.tagged(id, tag, registryReadMilliseconds),
      };
    }),
  );

/**
 * Puts `tag` back on the version it named before, for the packages a failed
 * batch already moved, and says what it could not put back.
 * @param {TagMove} move @param {ReadonlyArray<TagState>} moved
 */
const restoreTags = ({ addTag, tag }, moved) => {
  const stuck = moved
    .filter(
      ({ id, previous }) =>
        previous === "" || addTag(`${id}@${previous}`, tag).status !== 0,
    )
    .map(({ id }) => id);
  return stuck.length === 0
    ? `${tag} is back on its previous version for every package.`
    : `${tag} still names the new version for ${stuck.join(", ")}; rerun this job to move the rest.`;
};

/**
 * Moves `tag` of each package in `moving` to `move.version`, back to back with
 * no wait between them. When npm refuses one, the packages already moved go
 * back to their previous version, so a failure leaves no mix of two releases.
 * @param {TagMove} move @param {ReadonlyArray<TagState>} moving
 * @param {number} [index]
 */
const moveEach = (move, moving, index = 0) => {
  const next = moving[index];
  if (next === undefined) return;
  const moved = move.addTag(`${next.id}@${move.version}`, move.tag);
  if (moved.status !== 0) {
    throw new Error(
      `${moved.stderr.trim()}\nMoving ${move.tag} through OIDC needs dist-tag changes allowed on the package's npm trusted publisher.\n${restoreTags(move, moving.slice(0, index))}`,
    );
  }
  moveEach(move, moving, index + 1);
};

/**
 * Moves `tag` of every public package to the canary `version`, which npm must
 * already serve for every one of them, unless it names that canary or a newer
 * one. All reads come first and the moves follow back to back, so packages
 * disagree for the seconds of the moves and no longer. It then waits
 * until npm serves the tag on every package.
 * @param {TagMove} move
 */
export const moveTag = async (move) => {
  const { clock, lookups, report, tag, version } = move;
  const states = await tagStates(move);
  const moving = states.filter(({ previous }) =>
    movesTagForward(previous, version),
  );
  moveEach(move, moving);
  await Promise.all(
    moving.map(({ id }) =>
      awaitServed({
        accept: (tagged) => tagged === version,
        clock,
        deadline: clock.now() + tagWaitMilliseconds,
        read: () => lookups.tagged(id, tag, registryReadMilliseconds),
        what: `${id} ${tag} on ${version}`,
      }),
    ),
  );
  states.forEach(({ id, previous }) => {
    report(
      moving.some((state) => state.id === id)
        ? `${id}@${version}: now ${tag}`
        : `${id}@${version}: ${tag} stays on ${previous}`,
    );
  });
};

/** @param {unknown} value */
const tagText = (value) =>
  typeof value === "string" && value !== "" ? value : "(none)";

/** The package whose `canary` every other package's must match. */
const referencePackage = "@maiaos/cli";

/**
 * The dist-tag disagreements of the public packages, each as one line; empty
 * when they agree. A package drifts when it has no `canary`, when its `latest`
 * names another version than its `canary`, or when its `canary` names another
 * version than the CLI's, which is what an install from `canary` would mix.
 * Each package's tags come from one read of its dist-tags, so a tag moving
 * between two reads never shows as drift.
 * @param {(id: string) => Promise<Readonly<Record<string, unknown>>>} readTags
 * @returns {Promise<ReadonlyArray<string>>}
 */
export const tagDrift = async (readTags) => {
  const tags = await Promise.all(
    RELEASE_PACKAGES.map(async ({ id }) => ({ id, tags: await readTags(id) })),
  );
  const reference = tagText(
    tags.find(({ id }) => id === referencePackage)?.tags.canary,
  );
  return tags.flatMap(({ id, tags: { canary, latest } }) => [
    ...(tagText(canary) === "(none)" || latest !== canary
      ? [`${id}: latest ${tagText(latest)}, canary ${tagText(canary)}`]
      : []),
    ...(tagText(canary) === reference
      ? []
      : [
          `${id}: canary ${tagText(canary)}, ${referencePackage} canary ${reference}`,
        ]),
  ]);
};

/**
 * Reads the dist-tags until every public package's `canary` and `latest` name
 * one version or the deadline passes, every `pollMilliseconds`, so a registry
 * that answers late or fails once does not fail the run. Returns the drift
 * left, a failed read included; empty when aligned.
 * @param {Readonly<{ clock: Clock; deadline: number; readTags: (id: string) => Promise<Readonly<Record<string, unknown>>> }>} wait
 * @returns {Promise<ReadonlyArray<string>>}
 */
export const awaitAligned = async (wait) => {
  const { clock, deadline, readTags } = wait;
  const drift = await tagDrift(readTags).catch(
    (/** @type {unknown} */ error) => [
      `the registry read failed: ${error instanceof Error ? error.message : String(error)}`,
    ],
  );
  const remaining = deadline - clock.now();
  if (drift.length === 0 || remaining <= 0) return drift;
  await clock.sleep(Math.min(pollMilliseconds, remaining));
  return awaitAligned(wait);
};

/**
 * The private user config npm runs with: the registry and no provenance, which
 * npm does not make for a private repository. It holds no credential: npm
 * trusted publishing (OIDC) is the one way in (D-276).
 */
export const publishUserConfig = `registry=${registry}\nprovenance=false\n`;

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
 * working directory and no config file the caller names applies.
 * @returns {NpmContext}
 */
const publishContext = () => {
  refuseAmbientCredentials();
  const cwd = mkdtempSync(join(tmpdir(), "maia-publish-"));
  // The private config goes when the script exits.
  process.once("exit", () => {
    rmSync(cwd, { force: true, recursive: true });
  });
  const userConfig = join(cwd, "user.npmrc");
  const globalConfig = join(cwd, "global.npmrc");
  writeFileSync(userConfig, publishUserConfig, { mode: 0o600 });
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

/** @param {string} line */
const report = (line) => {
  process.stdout.write(`${line}\n`);
};

/** @param {MovedTag} tag @param {string} version */
const tagCommand = async (tag, version) => {
  tagPackages(version); // refuses a version that is not a canary before npm runs
  const context = publishContext();
  await withSystemClock((clock) =>
    moveTag({
      addTag: (spec, name) => npm(context, ["dist-tag", "add", spec, name]),
      clock,
      lookups: npmLookups,
      report,
      tag,
      version,
    }),
  );
};

/** Fails unless `canary` and `latest` name one version of every public package. */
const alignedCommand = async () => {
  const drift = await withSystemClock((clock) =>
    awaitAligned({
      clock,
      deadline: clock.now() + alignedWaitMilliseconds,
      readTags: (id) => registryTagsOf(id),
    }),
  );
  if (drift.length > 0) {
    throw new Error(
      `The dist-tags of the public packages disagree:\n${drift.join("\n")}\nRerun the job that moves canary and latest, or the next canary publish moves them.`,
    );
  }
  report("canary and latest name one version of every public package.");
};

/** @param {string} directory @param {string} version */
const verifiedSteps = (directory, version) =>
  publishSteps({
    directory,
    packages: verifyNpmTarballs({ directory, version }),
    version,
  });

/** @param {string} directory @param {string} version */
const publishCommand = async (directory, version) => {
  const steps = verifiedSteps(directory, version);
  const publish = npmPublish(publishContext());
  const deadline = publishBudgetMilliseconds;
  await withSystemClock((clock) =>
    publishRelease(
      { clock, deadline, lookups: npmLookups, publish, report, version },
      steps,
    ),
  );
};

/** @param {string} directory @param {string} version */
const servedCommand = async (directory, version) => {
  const steps = verifiedSteps(directory, version);
  const deadline = servedBudgetMilliseconds;
  await withSystemClock((clock) =>
    servedRelease(
      { clock, deadline, lookups: npmLookups, report, version },
      steps,
    ),
  );
};

const directoryCommands = new Map([
  ["publish", publishCommand],
  ["served", servedCommand],
]);

/**
 * @param {string | undefined} command
 * @param {Readonly<{ directory?: string; version?: string }>} values
 */
const runCommandLine = async (command, { directory, version }) => {
  if (command === "aligned") return alignedCommand();
  if (version === undefined) throw new Error("Expected --version.");
  if (command === "canary" || command === "latest") {
    return tagCommand(command, version);
  }
  const run = directoryCommands.get(command ?? "");
  if (run === undefined || directory === undefined) {
    throw new Error(
      "Usage: publish-npm.mjs publish --directory D --version V | served --directory D --version V | canary --version V | latest --version V | aligned",
    );
  }
  return run(directory, version);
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
