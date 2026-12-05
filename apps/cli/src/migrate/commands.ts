import { resolve } from "node:path";

import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { cell, reportError, writeSuccess } from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import { readManifestFile } from "../import/batch/index.js";

import { MAX_MIGRATION_BYTES, parseMigrationFile } from "./format.js";
import type { PlanContext, PlanItem } from "./item.js";
import { type MigrationPlan, PLAN_CLASSES, planMigration } from "./plan.js";

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

/** What `maia migrate plan` reports. */
export type CliMigrationPlan = {
  readonly command: "migrate.plan";
  readonly result: MigrationPlan;
};

const line = (...cells: readonly string[]): string =>
  cells.map(cell).join("\t");

/** What a `create` stands for: a forecast from reads, which the Node settles at apply. */
const NO_MATCH = "no match found; the Node may still refuse";

const noteOf = (item: PlanItem): string => {
  if (item.action === "exists") return `${item.id} by ${item.matchedBy}`;
  return item.action === "skip" ? item.reason : NO_MATCH;
};

/** One line per class and per item, tab separated, then the digest; `--json` keeps the whole plan. */
const formatPlan = ({
  result: { classes, digest, node },
}: CliMigrationPlan): string =>
  [
    ...PLAN_CLASSES.flatMap((kind) => {
      const { create, exists, items, notImportable, skip } = classes[kind];
      return items.length === 0
        ? []
        : [
            line(
              kind,
              String(items.length),
              notImportable === undefined
                ? `create ${String(create)}, exists ${String(exists)}, skip ${String(skip)}`
                : `not importable yet: ${notImportable.reason}`,
            ),
            ...items.map((item) =>
              line(
                "",
                item.action,
                item.sourceId,
                item.contentHash,
                noteOf(item),
              ),
            ),
          ];
    }),
    line("digest", digest, `Node ${node.name}`, node.instanceId),
    "",
  ].join("\n");

const readFrom = (tokens: readonly string[]): string => {
  const parsed = parseOptions(tokens, new Set(["--from"]));
  requirePositionals(parsed.positionals, 0);
  const from = parsed.options.get("--from");
  if (from === undefined)
    throw new CliArgumentError("Option '--from' is required.");
  return from;
};

/**
 * `maia migrate plan --from <file>`: validates a `maia.migration/v1` file and
 * prints a forecast of what an apply would ask of the addressed Node. Every
 * call is a read operation and the command asks nothing; an item it skips,
 * and a class no operation imports yet, are part of a plan that ends with
 * code 0.
 */
export const runMigratePlan = (
  tokens: readonly string[],
  context: PlanContext,
): CommandEffect =>
  Effect.gen(function* () {
    const from = resolve(context.io.cwd ?? process.cwd(), readFrom(tokens));
    const file = yield* Effect.flatMap(
      readManifestFile(from, MAX_MIGRATION_BYTES),
      parseMigrationFile,
    );
    return yield* planMigration(file, context).pipe(
      Effect.map((result) => {
        writeSuccess<CliMigrationPlan>(
          { command: "migrate.plan", result },
          context,
          formatPlan,
        );
        return 0;
      }),
      Effect.catch((error) => Effect.sync(() => reportError(error, context))),
    );
  });
