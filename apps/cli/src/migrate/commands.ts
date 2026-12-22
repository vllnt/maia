import { resolve } from "node:path";

import type { ProtocolError } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { cell, reportError, writeSuccess } from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  promptOrRefuse,
  readPipedPreview,
  requestedTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import { readManifestFile } from "../import/batch/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import {
  type AppliedItem,
  type ApplyContext,
  applyPlan,
  type MigrationApply,
  pendingOf,
} from "./apply.js";
import {
  MAX_MIGRATION_BYTES,
  type MigrationFile,
  parseMigrationFile,
} from "./format/index.js";
import type { PlanContext, PlanItem, Read } from "./plan/index.js";
import {
  type MigrationPlan,
  PLAN_CLASSES,
  type PlanClass,
  planMigration,
} from "./plan/index.js";
import { isGap, type MigrationVerify, verifyPlan } from "./verify.js";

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
const formatPlan = ({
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

const readFrom = (options: ReadonlyMap<string, string>): string => {
  const from = options.get("--from");
  if (from === undefined)
    throw new CliArgumentError("Option '--from' is required.");
  return from;
};

/** `--from <file>` and nothing else. */
const readFromOnly = (tokens: readonly string[]): string => {
  const parsed = parseOptions(tokens, new Set(["--from"]));
  requirePositionals(parsed.positionals, 0);
  return readFrom(parsed.options);
};

/** `--from <file>` and the actor `--accountable` names, which the plan's Agent checks take. */
const readPlan = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--accountable", "--from"]));
  requirePositionals(parsed.positionals, 0);
  return {
    accountable: parsed.options.get("--accountable"),
    from: readFrom(parsed.options),
  };
};

/** The file a command names, read and decoded. */
const fileFrom = (
  from: string,
  context: PlanContext,
): Effect.Effect<MigrationFile, CliArgumentError> =>
  Effect.flatMap(
    readManifestFile(
      resolve(context.io.cwd ?? process.cwd(), from),
      MAX_MIGRATION_BYTES,
    ),
    parseMigrationFile,
  );

/** A read of the Node as a result: its value, or the Node's refusal. */
const settled = <TValue>(
  read: Read<TValue>,
): Effect.Effect<CliNodeResult<TValue>, never, SecureRandom.SecureRandom> =>
  read.pipe(
    Effect.map((value) => ({ ok: true as const, value })),
    Effect.catch((error) => Effect.succeed({ error, ok: false as const })),
  );

/** Runs a read of the Node; a refusal ends the command with its exit code. */
const reported = (
  read: Read<number>,
  context: PlanContext,
): Effect.Effect<number, never, SecureRandom.SecureRandom> =>
  Effect.catch(read, (error) => Effect.sync(() => reportError(error, context)));

/**
 * `maia migrate plan --from <file> [--accountable <actor-id>]`: validates a
 * `maia.migration/v1` file and prints a forecast of what an apply would ask
 * of the addressed Node, with each item the Node's create checks refuse.
 * Every call is a read operation and the command asks nothing; an item it
 * skips or refuses, and a class no operation imports yet, are part of a plan
 * that ends with code 0.
 */
export const runMigratePlan = (
  tokens: readonly string[],
  context: PlanContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { accountable, from } = readPlan(tokens);
    const file = yield* fileFrom(from, context);
    return yield* reported(
      Effect.map(planMigration(file, context, accountable), (result) => {
        writeSuccess<CliMigrationPlan>(
          { command: "migrate.plan", result },
          context,
          formatPlan,
        );
        return 0;
      }),
      context,
    );
  });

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

/** Exit code of an apply that left an item undone, or of a verify that found a gap. */
const EXIT_INCOMPLETE = 1;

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
const formatApply = ({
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
const formatVerify = ({ result }: CliMigrationVerify): string =>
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

const UNDONE = ["refused", "unknown", "not-attempted"] as const;

/** The count of each undone outcome of an apply, as `refused 2, not-attempted 1`. */
const undoneCounts = (items: readonly AppliedItem[]): string =>
  UNDONE.flatMap((outcome) => {
    const count = items.filter((item) => item.outcome === outcome).length;
    return count === 0 ? [] : [`${outcome} ${String(count)}`];
  }).join(", ");

/**
 * The items an apply left undone, as the error `--json` carries beside
 * `ok: false`: their counts, and the first refused or unknown item. Each item
 * of the result carries its own `code` and `reason`.
 */
const undoneOf = (items: readonly AppliedItem[]): ProtocolError | undefined => {
  const first = items.find(
    ({ outcome }) => outcome === "refused" || outcome === "unknown",
  );
  if (first === undefined) return undefined;
  const unknown = items.some(({ outcome }) => outcome === "unknown");
  return {
    code: unknown ? "outcome_unknown" : "invalid_argument",
    message: `${undoneCounts(items)}; first ${first.class} ${first.sourceId}: ${first.reason ?? ""} The apply went on with every other item; fix these and apply again.`,
    retryable: unknown,
  };
};

const finishApply = (context: PlanContext, result: MigrationApply): number => {
  const error = undoneOf(result.items);
  writeSuccess<CliMigrationApply>(
    { command: "migrate.apply", result },
    error === undefined ? context : { ...context, error, ok: false },
    formatApply,
  );
  return error === undefined ? 0 : EXIT_INCOMPLETE;
};

const APPLY_OPTIONS: ReadonlySet<string> = new Set([
  "--accountable",
  "--digest",
  "--from",
]);

/**
 * `migrate apply --from <file> [--digest <digest>] [--accountable <actor-id>]`
 * and how it confirms. A digest is the confirmation of the plan it names, so
 * `--digest` alone applies; `--confirm-stdin` takes it from a piped preview.
 */
const readApply = (tokens: readonly string[], context: PlanContext) => {
  const parsed = parseOptions(tokens, APPLY_OPTIONS, new Set(TWO_PHASE_FLAGS));
  requirePositionals(parsed.positionals, 0);
  const digest = parsed.options.get("--digest");
  const requested = requestedTwoPhaseMode(parsed.flags);
  const accountable = parsed.options.get("--accountable");
  return {
    ...(accountable === undefined ? {} : { accountable }),
    ...(digest === undefined ? {} : { digest }),
    from: readFrom(parsed.options),
    mode: requested ?? (digest === undefined ? promptOrRefuse(context) : "yes"),
  };
};

const PLAN_DIGEST = /^sha256:[0-9a-f]{64}$/u;

/**
 * The digest of a preview piped to `--confirm-stdin`: the output of
 * `migrate apply --dry-run` or `migrate plan`, with `--json`. A `--digest`
 * the command also names must be the same.
 */
const pipedDigest = (
  context: PlanContext,
  named: string | undefined,
): Effect.Effect<string, CliArgumentError> =>
  Effect.flatMap(readPipedPreview(context), (preview) => {
    const digest: unknown = Reflect.get(preview, "digest");
    if (typeof digest !== "string" || !PLAN_DIGEST.test(digest))
      return Effect.fail(
        new CliArgumentError(
          "The piped preview is invalid; pipe the output of 'maia --json migrate apply --from <file> --dry-run'.",
        ),
      );
    return named === undefined || named === digest
      ? Effect.succeed(digest)
      : Effect.fail(
          new CliArgumentError(
            "The piped preview names another digest than '--digest'.",
          ),
        );
  });

/** The digest an apply names, against the plan made now: a changed file or Node refuses before any write. */
const staleOf = (
  plan: MigrationPlan,
  digest: string | undefined,
): ProtocolError | undefined =>
  digest === undefined || digest === plan.digest
    ? undefined
    : {
        code: "revision_conflict",
        message: `The plan's digest is now ${plan.digest}, not ${digest}: the file or the Node changed. Plan again, review it, then apply by the new digest.`,
        retryable: false,
      };

const accountableOf = ({ accountable }: { readonly accountable?: string }) =>
  accountable === undefined ? {} : { accountable };

/** An apply's input; `--confirm-stdin` confirms by the digest of the piped preview. */
const applyInput = (tokens: readonly string[], context: PlanContext) =>
  Effect.suspend(() => {
    const read = readApply(tokens, context);
    return read.mode === "confirm-stdin"
      ? Effect.map(pipedDigest(context, read.digest), (digest) => ({
          ...read,
          digest,
          mode: "yes" as const,
        }))
      : Effect.succeed({ ...read, mode: read.mode });
  });

/** What a person at the terminal reads before an apply: the plan. */
const APPLY_PROMPT = {
  describe: (result: MigrationPlan) =>
    formatPlan({ command: "migrate.plan", result }),
  question: "Apply this migration?",
};

/**
 * `maia migrate apply --from <file>`: plans again, then asks the Node to
 * create each item the plan forecasts as `create`, through that item's own
 * preview, confirmation and receipt. `--digest` binds the apply to a plan a
 * person or an agent reviewed: a file or Node that changed since refuses
 * before any write. Each item keeps its command ID, so a second apply finds
 * the receipts and creates nothing, and an apply after a failure resumes.
 */
export const runMigrateApply = (
  tokens: readonly string[],
  context: ApplyContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = yield* applyInput(tokens, context);
    const file = yield* fileFrom(input.from, context);
    const planning = planMigration(file, context, input.accountable);
    const planned = yield* settled(planning);
    if (!planned.ok) return reportError(planned.error, context);
    const plan = planned.value;
    const stale = staleOf(plan, input.digest);
    if (stale !== undefined) return reportError(stale, context);
    return yield* runTwoPhase({
      confirm: () =>
        settled(applyPlan(plan, { ...accountableOf(input), context, file })),
      context,
      mode: input.mode,
      preview: () => Effect.succeed({ ok: true as const, value: plan }),
      prompt: APPLY_PROMPT,
      writeConfirm: (answer) =>
        answer.ok
          ? finishApply(context, answer.value)
          : reportError(answer.error, context),
      writePreview: (answer) =>
        answer.ok
          ? finishApply(context, pendingOf(answer.value))
          : reportError(answer.error, context),
    });
  });

/**
 * `maia migrate verify --from <file>`: compares each item of the file with
 * what the Node holds, from the same reads as a plan, and writes nothing.
 * It ends with code 0 when every importable item matches, and 1 on a gap.
 */
export const runMigrateVerify = (
  tokens: readonly string[],
  context: PlanContext,
): CommandEffect =>
  Effect.gen(function* () {
    const file = yield* fileFrom(readFromOnly(tokens), context);
    return yield* reported(
      Effect.map(planMigration(file, context), (plan) => {
        const result = verifyPlan(plan);
        const gap = result.items.find(isGap);
        const error: ProtocolError | undefined =
          gap === undefined
            ? undefined
            : {
                code: "migration_gap",
                message: `${String(result.gaps)} items differ from the file, first ${gap.class} ${gap.sourceId} (${gap.status}).`,
                retryable: false,
              };
        writeSuccess<CliMigrationVerify>(
          { command: "migrate.verify", result },
          error === undefined ? context : { ...context, error, ok: false },
          formatVerify,
        );
        return error === undefined ? 0 : EXIT_INCOMPLETE;
      }),
      context,
    );
  });
