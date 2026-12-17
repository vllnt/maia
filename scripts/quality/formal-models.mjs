import { Buffer } from "node:buffer";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";
import { makeTemporaryDirectory } from "../lib/temporary-directory.mjs";

export const tlc = {
  sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
  url: "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar",
  version: "1.7.4",
};

/**
 * @typedef {Readonly<{ bug: string; fix: string; violates: string }>} Replay
 * @typedef {Readonly<{ config: string; replays: ReadonlyArray<Replay>; spec: string }>} Model
 * @typedef {Readonly<{ kind: "held" } | { kind: "violated"; invariant: string } | { kind: "failed" }>} TlcResult
 */

/** @type {ReadonlyArray<Model>} */
export const models = [
  {
    config: "services/node/src/harness/codex/formal/CodexTurn.cfg",
    replays: [
      {
        bug: "interruptIgnored",
        fix: "360622b5f",
        violates: "InterruptAnswered",
      },
      {
        bug: "retryWhileHeld",
        fix: "bea029ff8",
        violates: "NoRetryFailureWhileHeld",
      },
      {
        bug: "definiteOnRefusal",
        fix: "46191393e",
        violates: "DefiniteNeedsConfirmation",
      },
      {
        bug: "definiteOnDeath",
        fix: "e32baa7e8",
        violates: "DefiniteNeedsConfirmation",
      },
    ],
    spec: "services/node/src/harness/codex/formal/CodexTurn.tla",
  },
];

/**
 * @param {Readonly<{ status: number; stdout: string }>} run
 * @returns {TlcResult}
 */
export const tlcResult = ({ status, stdout }) => {
  const violated = /Error: Invariant (\w+) is violated\./u.exec(stdout);
  if (violated?.[1] !== undefined)
    return { invariant: violated[1], kind: "violated" };
  if (
    status === 0 &&
    stdout.includes("Model checking completed. No error has been found.")
  )
    return { kind: "held" };
  return { kind: "failed" };
};

/** @param {TlcResult} result */
const reported = (result) => {
  if (result.kind === "violated") return `broke ${result.invariant}`;
  return result.kind === "held" ? "held" : "TLC did not finish";
};

/**
 * @param {string} name
 * @param {string | undefined} mustBreak
 * @param {TlcResult} result
 * @returns {string | undefined}
 */
export const judge = (name, mustBreak, result) => {
  if (mustBreak === undefined)
    return result.kind === "held"
      ? undefined
      : `${name}: ${reported(result)}; read TLC's trace below, then fix the code or, when the code changed on purpose, the model`;
  if (result.kind === "violated" && result.invariant === mustBreak) return;
  return `${name}: the replay must break ${mustBreak} but ${reported(result)}; the model no longer catches that defect, so restore the property instead of weakening it`;
};

/** @param {string} config @param {string} bug */
export const withBug = (config, bug) => {
  const replaced = config.replace(/^(\s*Bug\s*=\s*)"none"\s*$/mu, `$1"${bug}"`);
  if (replaced === config)
    throw new Error(
      'the model configuration must set Bug = "none" on its own line',
    );
  return replaced;
};

/** @param {string} cacheDirectory */
const tlcJar = async (cacheDirectory) => {
  const jar = join(cacheDirectory, `tla2tools-${tlc.version}.jar`);
  if (!existsSync(jar)) {
    const response = await globalThis.fetch(tlc.url);
    if (!response.ok)
      throw new Error(
        `TLC download failed: HTTP ${String(response.status)} from ${tlc.url}`,
      );
    mkdirSync(cacheDirectory, { recursive: true });
    writeFileSync(jar, Buffer.from(await response.arrayBuffer()));
  }
  const digest = createHash("sha256").update(readFileSync(jar)).digest("hex");
  if (digest !== tlc.sha256)
    throw new Error(
      `${jar} has sha256 ${digest}, not the pinned ${tlc.sha256}; delete it and run again`,
    );
  return jar;
};

/** @param {string} jar @param {string} specPath @param {string} config */
const runTlc = (jar, specPath, config) => {
  const directory = makeTemporaryDirectory(join(tmpdir(), "formal-model-"));
  const spec = join(directory.path, basename(specPath));
  copyFileSync(specPath, spec);
  writeFileSync(join(directory.path, "model.cfg"), config);
  const output = runCommand({
    arguments: [
      "-XX:+UseParallelGC",
      "-cp",
      jar,
      "tlc2.TLC",
      "-workers",
      "1",
      "-metadir",
      join(directory.path, "states"),
      "-config",
      "model.cfg",
      spec,
    ],
    command: "java",
    cwd: directory.path,
    maximumBufferBytes: 64 * 1024 * 1024,
    timeoutMilliseconds: 300_000,
  });
  directory.remove();
  return output;
};

/** @param {Model} model @param {string} config */
const runsOf = (model, config) => [
  { config, mustBreak: undefined, name: basename(model.spec) },
  ...model.replays.map((replay) => ({
    config: withBug(config, replay.bug),
    mustBreak: replay.violates,
    name: `${basename(model.spec)} replaying ${replay.fix}^ (${replay.bug})`,
  })),
];

/**
 * @param {string} jar @param {Model} model @param {string} root
 * @returns {ReadonlyArray<string>}
 */
const checkModel = (jar, model, root) =>
  runsOf(model, readFileSync(join(root, model.config), "utf8")).flatMap(
    (run) => {
      const output = runTlc(jar, join(root, model.spec), run.config);
      const finding = judge(run.name, run.mustBreak, tlcResult(output));
      if (finding === undefined) {
        console.log(`ok ${run.name}`);
        return [];
      }
      const trace = output.stdout.slice(
        Math.max(0, output.stdout.indexOf("Error:")),
      );
      console.error(`not ok ${finding}\n${trace.slice(0, 8000)}`);
      return [finding];
    },
  );

if (isDirectRun(import.meta.url)) {
  const jar = await tlcJar(
    join(repositoryRoot, "node_modules", ".cache", "tlaplus"),
  );
  const findings = models.flatMap((model) =>
    checkModel(jar, model, repositoryRoot),
  );
  process.exitCode = findings.length === 0 ? 0 : 1;
}
