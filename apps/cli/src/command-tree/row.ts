import type {
  localNodeRequestPayloadSchema,
  SessionAttachFrame,
} from "@maiaos/sdk";
import type * as Effect from "effect/Effect";

import type { CommandContext, CommandEffect } from "../command-line/index.js";

/** A Node request method or stream operation a leaf calls. */
export type TreeOperation =
  | ReturnType<typeof localNodeRequestPayloadSchema.parse>["method"]
  | SessionAttachFrame["operationId"];

/**
 * How a leaf maps to operations, declared on the leaf: one operation by
 * default; `discriminant` leaves share one operation and fix a parameter;
 * `two-phase` leaves preview then confirm; `composite` leaves add local work
 * to their operations; `shortcut` leaves are a second path to another leaf;
 * `local` leaves call no Node operation.
 */
export type TreeLeafKind =
  | "composite"
  | "discriminant"
  | "local"
  | "operation"
  | "shortcut"
  | "two-phase";

/** A route argument, or alternatives such as `--project` and `--workspace`, of which a command gives one. */
export type LeafRoute = readonly [string, string] | string;

/** Runs one leaf with the tokens after its path. */
export type LeafRunner = (
  tokens: readonly string[],
  context: CommandContext,
) => CommandEffect;

/**
 * Checks a leaf on this machine alone, with its path and the tokens after
 * it, before the CLI routes the leaf or resolves its references; it throws a
 * refusal, so the CLI asks no Node.
 */
export type LeafGate = (
  tokens: readonly string[],
  context: CommandContext,
  path: readonly string[],
) => Effect.Effect<void>;

/**
 * A leaf's runner, or gate: the feature module that exports it, loaded when
 * the leaf runs, and its export name.
 */
export type RunnerReference = readonly [
  load: () => Promise<object>,
  name: string,
];

export type LeafExtra = {
  readonly example?: string;
  /** A local check that runs before the CLI routes the leaf or resolves its references, so a refusal reaches no Node. */
  readonly gate?: RunnerReference;
  /** The CLI refuses the global `--json` for this leaf, from this mark alone: it prints a script or hands the terminal to the agent. */
  readonly json?: false;
  readonly kind?: Exclude<TreeLeafKind, "operation">;
  /** A local leaf that still reaches a Node, so it admits `--profile` and `--node`. */
  readonly node?: true;
  /** `--node` does not apply: the leaf manages this machine's Node registry, or names the Nodes it works on. */
  readonly remote?: false;
  /** The argument whose exact ID selects the one Node that holds it, without `--node` (D-175); alternatives route by the one given. */
  readonly route?: LeafRoute;
  readonly run: RunnerReference;
};

/**
 * One usage of a leaf: path words then grammar, availability (0 implemented,
 * 1 release-disabled candidate), its operations, a one-sentence summary, and
 * its runner with an optional example and declared kind.
 */
export type LeafRow = readonly [
  usage: string,
  availability: 0 | 1,
  operations: "" | readonly TreeOperation[] | TreeOperation,
  summary: string,
  extra: LeafExtra,
];

/** A group's path words and its one-sentence summary. */
export type GroupRow = readonly [path: string, summary: string];

/** One feature's part of the command tree, authored beside the feature. */
export type TreeFragment = {
  readonly groups: readonly GroupRow[];
  readonly leaves: readonly LeafRow[];
};
