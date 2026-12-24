import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The verifier tests' shared reply helpers, and each story's own cases
 * (`cases/<id>.mjs`, or `cases/<id>/index.mjs` when the story's cases
 * outgrow one file), which `verifiers.test.mjs` finds by name so
 * a story's cases edit no shared file. A cases module exports `world`, the
 * fake CLI's replies its verifier passes on; `failures`, each a pattern
 * the verifier's reason must match, the replies that must fail it and,
 * for a verifier that reads its runner's record, the record that must;
 * when its verifier reads more, `environment({ cli })`; and, when it reads
 * a runner's record (`MAIA_BENCH_EXPECTED`), `record`, the one it passes
 * on, and `passes`, any other records it must pass on.
 *
 * @typedef {{ body: object | string; status?: number; stderr?: string }} Reply a reply's JSON, or the text a person reads or `curl` prints, and any error output it prints besides
 * @typedef {ReadonlyArray<readonly [string, Reply]>} World the fake CLI's replies by arguments joined with spaces
 * @typedef {{ id: string; type: string }} Target
 * @typedef {{ method: string; receiptId: string; target: Target }} Listed
 * @typedef {{ actorId?: string; target: Target }} Shown
 * @typedef {Record<string, unknown>} Result
 * @typedef {Readonly<{ environment?: (paths: Readonly<{ cli: string }>) => Readonly<Record<string, string>>; failures: ReadonlyArray<Failure>; id: string; passes?: ReadonlyArray<unknown>; record?: unknown; world: World }>} StoryCases
 * @typedef {readonly [RegExp, World, unknown?]} Failure a reason pattern, the replies and, in place of the story's record, the record that must fail the verifier with it
 */

/** A deep copy of recorded JSON. @template T @param {T} value @returns {T} */
export const copied = (value) => {
  /** @type {unknown} */
  const parsed = JSON.parse(JSON.stringify(value));
  return /** @type {T} */ (parsed);
};

/** The result inside a recorded reply. @param {Reply} recorded @returns {Result} */
export const resultIn = (recorded) => {
  const outer = /** @type {{ result: Result }} */ (recorded.body).result;
  return /** @type {Result | undefined} */ (outer.result) ?? outer;
};

/** A copy of the call `key` recorded in `trail`. @param {World} trail @param {string} key @returns {Reply} */
export const recordedIn = (trail, key) => {
  const found = trail.find(([recorded]) => recorded === key);
  assert.ok(found !== undefined, key);
  return copied(found[1]);
};

/** The CLI call `key` recorded in `trail`, with `change` applied to a copy of its result. @param {World} trail @param {string} key @param {(result: Result) => void} change @returns {World} */
export const changedIn = (trail, key, change) => {
  const copy = recordedIn(trail, key);
  change(resultIn(copy));
  return [[key, copy]];
};

/** The nth call recorded in `trail` whose key starts with `prefix`. @param {World} trail @param {string} prefix @param {number} index */
export const keyIn = (trail, prefix, index) => {
  const key = trail
    .map(([recorded]) => recorded)
    .filter((recorded) => recorded.startsWith(prefix))[index];
  assert.ok(key !== undefined, prefix);
  return key;
};

/** Whether a value is a list of `[key, reply]` pairs. @param {unknown} value @returns {value is World} */
const isWorld = (value) =>
  Array.isArray(value) &&
  value.every((entry) => Array.isArray(entry) && typeof entry[0] === "string");

/**
 * The problem with a cases module's exports, or undefined when it has a
 * world, at least one failure and, if any, an environment function.
 * @param {Record<string, unknown>} module
 */
const casesProblem = ({ environment, failures, world }) => {
  if (!isWorld(world)) return "exports no world of [arguments, reply] pairs";
  if (
    !Array.isArray(failures) ||
    failures.length === 0 ||
    !failures.every(
      (failure) =>
        Array.isArray(failure) &&
        failure.length <= 3 &&
        failure[0] instanceof RegExp &&
        isWorld(failure[1]),
    )
  )
    return "exports no failures: each a reason pattern and the replies that must fail the verifier";
  return environment === undefined || typeof environment === "function"
    ? undefined
    : "environment must be a function of the paths";
};

/**
 * Each story's own cases in `directory`, one module per story named for
 * it (a file, or a folder with an `index.mjs`); a module whose exports
 * lack a world or a failure throws, naming its file.
 * @param {string} directory @returns {Promise<ReadonlyArray<StoryCases>>}
 */
export const discoverCases = async (directory) => {
  const names = await readdir(directory, { withFileTypes: true });
  const modules = names
    .flatMap((entry) => {
      if (entry.isDirectory())
        return [{ file: join(entry.name, "index.mjs"), id: entry.name }];
      return entry.name.endsWith(".mjs") && !entry.name.endsWith(".test.mjs")
        ? [{ file: entry.name, id: entry.name.slice(0, -".mjs".length) }]
        : [];
    })
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));
  return Promise.all(
    modules.map(async ({ file, id }) => {
      const module = /** @type {Record<string, unknown>} */ (
        await import(pathToFileURL(join(directory, file)).href)
      );
      const problem = casesProblem(module);
      if (problem !== undefined) throw new Error(`${file}: ${problem}`);
      return /** @type {StoryCases} */ ({ ...module, id });
    }),
  );
};
