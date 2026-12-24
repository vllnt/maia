import { cell } from "../command-line/emit/index.js";

import type { AppliedItem, MigrationApply } from "./apply.js";
import type { MigrationPlan, PlanClass, PlanItem } from "./plan/index.js";
import { PLAN_CLASSES } from "./plan/index.js";
import type { MigrationVerify } from "./verify.js";

/** What `maia migrate plan` reports. */
export type CliMigrationPlan = {
  readonly command: "migrate.plan";
  readonly result: MigrationPlan;
};

const line = (...cells: readonly string[]): string =>
  cells.map(cell).join("\t");

/** What a `create` stands for: a forecast from reads, which the Node settles at apply. */
const NO_MATCH = "no match found; the Node may still refuse";

/** A routine whose interval the import raises to the shortest the Node takes. */
const clampNote = ({
  clamped,
}: Pick<PlanItem, "clamped">): readonly string[] =>
  clamped === undefined
    ? []
    : [
        `everyMinutes clamped from ${String(clamped.everyMinutes.from)} to the minimum ${String(clamped.everyMinutes.to)}`,
      ];

const noteOf = (item: PlanItem): string => {
  if (item.action === "refuse")
    return `${item.code}: ${item.reason} Fix: ${item.fix}`;
  if (item.action === "exists")
    return `${item.id} by ${item.matchedBy}${item.drift === true ? "; it no longer holds what the file says" : ""}`;
  return item.action === "skip" ? item.reason : NO_MATCH;
};

/** A class's count of each action, or why no operation imports it yet. */
const summaryOf = ({
  create,
  exists,
  notImportable,
  refuse,
  skip,
}: PlanClass): string =>
  notImportable === undefined
    ? `create ${String(create)}, refuse ${String(refuse)}, exists ${String(exists)}, skip ${String(skip)}`
    : `not importable yet: ${notImportable.reason}`;

/** One line per class and per item, tab separated, then the digest; `--json` keeps the whole plan. */
export const formatPlan = ({
  result: { classes, digest, node },
}: CliMigrationPlan): string =>
  [
    ...PLAN_CLASSES.flatMap((kind) => {
      const { items } = classes[kind];
      return items.length === 0
        ? []
        : [
            line(kind, String(items.length), summaryOf(classes[kind])),
            ...items.map((item) =>
              line(
                "",
                item.action,
                item.sourceId,
                item.contentHash,
                noteOf(item),
                ...clampNote(item),
              ),
            ),
          ];
    }),
    line("digest", digest, `Node ${node.name}`, node.instanceId),
    "",
  ].join("\n");

/** What `maia migrate apply` reports. */
export type CliMigrationApply = {
  readonly command: "migrate.apply";
  readonly result: MigrationApply;
};

/** What `maia migrate verify` reports. */
export type CliMigrationVerify = {
  readonly command: "migrate.verify";
  readonly result: MigrationVerify;
};

const appliedNote = (item: AppliedItem): string =>
  [item.id, item.receiptId, item.reason, item.commandId].find(
    (value) => value !== undefined,
  ) ?? "";

/** A paused routine, and the command that resumes it when there is one. */
const pausedNote = ({ paused, resume }: AppliedItem): readonly string[] => {
  if (paused !== true) return [];
  return [resume === undefined ? "paused" : `paused; resume: ${resume}`];
};

/** One line per item, tab separated, then the count and the digest. */
export const formatApply = ({
  result: { applied, digest, items, node },
}: CliMigrationApply): string =>
  [
    ...items.map((item) =>
      line(
        item.class,
        item.outcome,
        item.sourceId,
        appliedNote(item),
        ...pausedNote(item),
        ...clampNote(item),
      ),
    ),
    line("applied", String(applied)),
    line("digest", digest, `Node ${node.name}`, node.instanceId),
    "",
  ].join("\n");

/** A class's counts, then each of its items that does not match, and each paused routine. */
const verifyLines = (
  kind: (typeof PLAN_CLASSES)[number],
  { classes, items }: MigrationVerify,
): readonly string[] => {
  const counts = classes[kind];
  const named = Object.entries(counts);
  if (named.every(([, count]) => count === 0)) return [];
  return [
    line(
      kind,
      named.map(([status, count]) => `${status} ${String(count)}`).join(", "),
    ),
    ...items
      .filter(
        (item) =>
          item.class === kind &&
          (item.status !== "matches" || item.paused === true),
      )
      .map((item) =>
        line(
          "",
          item.status,
          item.sourceId,
          item.reason ?? item.id ?? "",
          ...(item.paused === true ? ["paused"] : []),
        ),
      ),
  ];
};

/** One line per class with its counts, one per item that is not a match, then the digest. */
export const formatVerify = ({ result }: CliMigrationVerify): string =>
  [
    ...PLAN_CLASSES.flatMap((kind) => verifyLines(kind, result)),
    line("gaps", String(result.gaps)),
    line(
      "digest",
      result.digest,
      `Node ${result.node.name}`,
      result.node.instanceId,
    ),
    "",
  ].join("\n");
