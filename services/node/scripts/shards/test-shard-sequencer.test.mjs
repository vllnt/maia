import { readFileSync } from "node:fs";
import { join } from "node:path";
import { URL } from "node:url";

import { expect, test } from "vitest";
import { BaseSequencer } from "vitest/node";

import {
  assignShards,
  defaultWeight,
} from "../../../../scripts/lib/testing/test-shards.mjs";

import { WeightedShardSequencer } from "./test-shard-sequencer.mjs";

/** @typedef {import("vitest/node").Vitest} Context */
/** @typedef {Array<import("vitest/node").TestSpecification>} Specifications */

/** @type {Readonly<Record<string, number>>} */
const weights = JSON.parse(
  readFileSync(new URL("test-shard-weights.json", import.meta.url), "utf8"),
);
const listed = Object.keys(weights);
const files = [...listed, "src/new.test.ts", "scripts/new.test.mjs"];

/** The part of Vitest's context that a sequencer reads. @param {string} root @param {{ index: number; count: number }} [shard] */
const contextOf = (root, shard) =>
  /** @type {Context} */ (/** @type {unknown} */ ({ config: { root, shard } }));

/** @param {string} root @param {ReadonlyArray<string>} paths */
const specificationsOf = (root, paths) =>
  /** @type {Specifications} */ (
    /** @type {unknown} */ (
      paths.map((path) => ({ moduleId: join(root, path) }))
    )
  );

/**
 * The files of shard `index` of `count`, as paths from the package.
 * @param {string} root @param {{ index: number; count: number }} shard
 */
const shardFiles = async (root, shard) => {
  const chosen = await new WeightedShardSequencer(contextOf(root, shard)).shard(
    specificationsOf(root, files),
  );
  return chosen.map(({ moduleId }) => moduleId.slice(root.length + 1)).sort();
};

test("each shard is the split of the shared function, wherever the package sits", async () => {
  const expected = assignShards(files, weights, 3);
  const roots = ["/work/maia/services/node", "/srv/other checkout/node"];
  const splits = await Promise.all(
    roots.map((root) =>
      Promise.all(
        expected.map((_, index) =>
          shardFiles(root, { count: 3, index: index + 1 }),
        ),
      ),
    ),
  );
  expect(splits).toEqual([expected, expected]);
  expect(expected.flat()).toHaveLength(files.length);
});

test("the committed weights split the listed files within 2% of the mean load", () => {
  const loads = assignShards(listed, weights, 3).map((paths) =>
    paths.reduce((total, path) => total + (weights[path] ?? defaultWeight), 0),
  );
  const mean = loads.reduce((total, load) => total + load, 0) / loads.length;
  expect(Math.max(...loads) - Math.min(...loads)).toBeLessThan(mean * 0.02);
});

test("without a shard the sequencer is the base class", async () => {
  const root = "/work/maia/services/node";
  /** @param {BaseSequencer} sequencer */
  const outcome = (sequencer) =>
    sequencer.shard(specificationsOf(root, listed)).then(
      (value) => ({ value }),
      (/** @type {unknown} */ error) => ({ error: String(error) }),
    );
  expect(await outcome(new WeightedShardSequencer(contextOf(root)))).toEqual(
    await outcome(new BaseSequencer(contextOf(root))),
  );
  expect(WeightedShardSequencer.prototype.sort).toBe(
    BaseSequencer.prototype.sort,
  );
});
