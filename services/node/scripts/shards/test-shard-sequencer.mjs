import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { URL } from "node:url";

import { BaseSequencer } from "vitest/node";

import { assignShards } from "../../../../scripts/lib/testing/test-shards.mjs";

/**
 * Splits `--shard=k/n` by measured file time instead of by file path hash, so
 * the shard jobs finish together (docs/contributing/testing.mdx#test-shards).
 * Vitest asks for a shard when the run has `--shard`, and `sort` stays the base
 * class's. `test-shard-weights.json` names a file by its path from this
 * package, wherever the repository sits on disk.
 */

/** @typedef {import("vitest/node").TestSpecification} Specification */

/** @type {Readonly<Record<string, number>>} */
const weights = JSON.parse(
  readFileSync(new URL("test-shard-weights.json", import.meta.url), "utf8"),
);

export class WeightedShardSequencer extends BaseSequencer {
  /** @override @param {Array<Specification>} files */
  async shard(files) {
    const { root, shard } = this.ctx.config;
    if (shard === undefined) return super.shard(files);
    /** @param {Specification} specification */
    const pathOf = ({ moduleId }) =>
      relative(root, moduleId).replaceAll("\\", "/");
    const mine = new Set(
      assignShards(files.map(pathOf), weights, shard.count)[shard.index - 1],
    );
    return files.filter((specification) => mine.has(pathOf(specification)));
  }
}
