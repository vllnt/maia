import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CODES } from "../stories/verify.mjs";

import { decodeRun, RUN_SCHEMA } from "./run-schema.mjs";

/**
 * The metrics collector of the experience benchmark (AX-1c). It turns what a
 * story runner observed into one `maia.bench/v1` run and writes it. It
 * measures nothing live: it reads a per-run cgroup v2 directory and the
 * install tree, and takes the verifier's output, the driver's counters and the
 * cold start samples as given. A run that does not decode never gets written.
 *
 * @typedef {import("./run-schema.mjs").Run} Run
 * @typedef {Readonly<{ cpuSeconds: number; idleRssBytes: number; peakRssBytes: number }>} Cgroup
 * @typedef {Readonly<{
 *   cgroupDirectory: string;
 *   coldStartMilliseconds: ReadonlyArray<number>;
 *   driver: Run["driver"];
 *   fault?: Run["fault"];
 *   finishedAt: Date;
 *   id: string;
 *   installDirectory: string;
 *   interventions: number;
 *   startedAt: Date;
 *   story: string;
 *   tokens?: Run["tokens"];
 *   tool: Run["tool"];
 *   turns: number;
 *   verifier: { status: number; stdout: string };
 * }>} Observed what a runner saw: the verifier's exit status and standard output, and the tool's name and version
 */

/** @param {string} directory @param {string} name */
const cgroupFile = (directory, name) =>
  readFileSync(join(directory, name), "utf8");

/** @param {string} directory @param {string} name */
const cgroupBytes = (directory, name) => {
  const value = cgroupFile(directory, name).trim();
  if (!/^\d+$/u.test(value)) throw new Error(`${name} is not a byte count`);
  return Number(value);
};

/**
 * The memory and CPU a per-run cgroup v2 directory charged: `memory.peak` is
 * the peak, `memory.current` the idle value once the run has settled (both
 * count page cache, the same for every tool) and `cpu.stat` `usage_usec` the
 * CPU time. A missing or unreadable file throws, so a run never gets measured
 * from a guess.
 * @param {string} directory
 * @returns {Cgroup}
 */
export const readCgroup = (directory) => {
  const usage = /^usage_usec (\d+)$/mu.exec(cgroupFile(directory, "cpu.stat"));
  if (usage?.[1] === undefined) throw new Error("cpu.stat has no usage_usec");
  return {
    cpuSeconds: Number(usage[1]) / 1_000_000,
    idleRssBytes: cgroupBytes(directory, "memory.current"),
    peakRssBytes: cgroupBytes(directory, "memory.peak"),
  };
};

/**
 * The size of the install: the bytes of every regular file under the
 * directory. Symbolic links do not count and hard links count once per path.
 * @param {string} directory
 * @returns {number}
 */
export const directoryBytes = (directory) =>
  readdirSync(directory, { withFileTypes: true }).reduce((total, entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return total + directoryBytes(path);
    return entry.isFile() ? total + statSync(path).size : total;
  }, 0);

/** The nearest-rank percentile of samples, `undefined` without samples. @param {ReadonlyArray<number>} samples @param {number} percent */
const percentile = (samples, percent) =>
  samples.toSorted((a, b) => a - b)[
    Math.ceil((percent / 100) * samples.length) - 1
  ];

/**
 * The verifier's own result, read from its exit status and its one JSON line
 * (`verify.mjs`). The two must agree and name the story. A crash, another exit
 * code or output that is not that line gives no result, and the run then
 * decodes as invalid. The agent's own claim never counts.
 * @param {Observed["verifier"]} output
 * @param {string} story
 * @returns {Run["verifier"] | undefined}
 */
export const parseVerifier = ({ status, stdout }, story) => {
  try {
    const line = stdout.trim().split("\n").at(-1) ?? "";
    const verdict =
      /** @type {{ reason: string; result: "fail" | "pass" | "unsupported"; story: string }} */ (
        JSON.parse(line)
      );
    if (verdict.story !== story || CODES[verdict.result] !== status) return;
    return verdict.result === "pass"
      ? { result: "pass" }
      : { reason: verdict.reason, result: verdict.result };
  } catch {
    // Output that is not JSON gives no result.
  }
};

/** The fields a run takes from its cgroup, cold start samples and install. @param {Observed} observed */
const measured = ({
  cgroupDirectory,
  coldStartMilliseconds,
  installDirectory,
}) => ({
  ...readCgroup(cgroupDirectory),
  coldStartMs: {
    p50: percentile(coldStartMilliseconds, 50),
    p95: percentile(coldStartMilliseconds, 95),
    samples: coldStartMilliseconds.length,
  },
  installBytes: directoryBytes(installDirectory),
});

/** The fields a run takes from the runner, with the verifier's result read from its output. @param {Observed} observed */
const reported = ({
  driver,
  fault,
  finishedAt,
  id,
  interventions,
  startedAt,
  story,
  tokens,
  tool,
  turns,
  verifier,
}) => ({
  driver,
  ...(fault === undefined ? {} : { fault }),
  id,
  interventions,
  startedAt: startedAt.toISOString(),
  story,
  ...(tokens === undefined ? {} : { tokens }),
  tool,
  turns,
  verifier: parseVerifier(verifier, story),
  wallSeconds: (finishedAt.getTime() - startedAt.getTime()) / 1000,
});

/**
 * One `maia.bench/v1` run from what the runner observed. It throws, naming the
 * run, when the run is invalid, for example when the verifier gave no result.
 * @param {Observed} observed
 * @returns {Run}
 */
export const collectRun = (observed) =>
  decodeRun({
    schema: RUN_SCHEMA,
    ...measured(observed),
    ...reported(observed),
  });

/**
 * Writes a run to `<directory>/<id>.json` and returns the path. The run
 * decodes again first, and a recorded run never gets overwritten.
 * @param {string} directory
 * @param {Run} run
 */
export const writeRun = (directory, run) => {
  const file = join(directory, `${decodeRun(run).id}.json`);
  writeFileSync(file, `${JSON.stringify(run, undefined, 2)}\n`, { flag: "wx" });
  return file;
};
