import { resolve } from "node:path";

import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import type { NodeSnapshotCliDependencies } from "./client.js";
import {
  type CliNodeSnapshotResult,
  formatNodeSnapshotResult,
  type NodeSnapshotResult,
} from "./output.js";

/** What the snapshot leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<NodeSnapshotCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<NodeSnapshotResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value): CliNodeSnapshotResult => ({
        command: value.method,
        result: value,
      }),
      toText: formatNodeSnapshotResult,
    });

const missingClient = () =>
  Effect.die(new Error("Missing node snapshot client."));

/** `maia-node-snapshot-20261208T101500Z.maia-snapshot`: the default file name, from the clock. */
const defaultFileName = (iso: string): string =>
  `maia-node-snapshot-${iso.replace(/\.\d+Z$/u, "Z").replaceAll(/[-:]/gu, "")}.maia-snapshot`;

/**
 * `maia node snapshot create [--out <path>]`: writes a snapshot of this
 * Node's store to a new file. A relative path, and the default name in the
 * current folder, resolve against the folder the command runs in.
 */
export const runNodeSnapshotCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { options, positionals } = parseOptions(tokens, new Set(["--out"]));
    requirePositionals(positionals, 0);
    const { createNodeSnapshot } = context.dependencies;
    if (createNodeSnapshot === undefined) return yield* missingClient();
    const out =
      options.get("--out") ??
      defaultFileName(DateTime.formatIso(yield* DateTime.now));
    if (out.length === 0)
      throw new CliArgumentError("Option '--out' needs a file path.");
    return write(context)(
      yield* createNodeSnapshot({ path: resolve(process.cwd(), out) }),
    );
  });

/**
 * `maia node snapshot restore --preview <path>`: checks a snapshot file and
 * names what a restore would replace, without writing anything. The restore
 * itself is not available yet, so the leaf requires `--preview`.
 */
export const runNodeSnapshotRestore = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { options, positionals } = parseOptions(
      tokens,
      new Set(["--preview"]),
    );
    requirePositionals(positionals, 0);
    const path = options.get("--preview");
    if (path === undefined || path.length === 0)
      throw new CliArgumentError(
        "Name the snapshot file with '--preview <path>'. This release previews a restore; it does not run one yet.",
      );
    const { previewNodeSnapshotRestore } = context.dependencies;
    if (previewNodeSnapshotRestore === undefined) return yield* missingClient();
    return write(context)(
      yield* previewNodeSnapshotRestore({ path: resolve(process.cwd(), path) }),
    );
  });
