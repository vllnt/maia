import {
  projectGuardConfirmParametersSchema,
  SESSION_GUARD_BOUNDS,
  type SessionGuardLimits,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  decodeJsonText,
  parseOptions,
  readExpectedRevision,
  recoverStdin,
  requirePositionals,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

const SHOW_USAGE = "maia project guard show <project-id>";
const CONFIRM_USAGE = "maia project guard confirm --input-stdin";
const PREVIEW_USAGE =
  "maia project guard preview <project-id> --expected-revision <revision> --max-depth <1..4> --max-live-children <1..64> --max-messages-per-minute <1..600> --max-leases-per-session <1..64> [--command-id <id>]";

/** A preview takes all four limits: a confirmed change replaces the whole guard. */
const LIMIT_OPTIONS = {
  maxDepth: "--max-depth",
  maxLeasesPerSession: "--max-leases-per-session",
  maxLiveChildren: "--max-live-children",
  maxMessagesPerMinute: "--max-messages-per-minute",
} as const satisfies Record<keyof SessionGuardLimits, string>;

/** An integer inside the SDK's bounds of `limit`; the SDK schema checks it again. */
const readLimit = (
  options: ReadonlyMap<string, string>,
  limit: keyof SessionGuardLimits,
): number => {
  const option = LIMIT_OPTIONS[limit];
  const value = options.get(option) ?? "";
  const { maximum, minimum } = SESSION_GUARD_BOUNDS[limit];
  const parsed = /^\d{1,4}$/u.test(value) ? Number(value) : 0;
  if (parsed < minimum || parsed > maximum)
    throw new CliArgumentError(
      `Option '${option}' must be an integer from ${String(minimum)} to ${String(maximum)}.`,
    );
  return parsed;
};

const readLimits = (
  options: ReadonlyMap<string, string>,
): SessionGuardLimits => ({
  maxDepth: readLimit(options, "maxDepth"),
  maxLeasesPerSession: readLimit(options, "maxLeasesPerSession"),
  maxLiveChildren: readLimit(options, "maxLiveChildren"),
  maxMessagesPerMinute: readLimit(options, "maxMessagesPerMinute"),
});

export const readGuardShow = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1, SHOW_USAGE);
  return Effect.succeed({ projectId: parsed.positionals[0] ?? "" });
};

/** The command ID is the caller's or a fresh one; the confirmation repeats it. */
export const readGuardPreview = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-revision",
      ...Object.values(LIMIT_OPTIONS),
    ]),
  );
  requirePositionals(parsed.positionals, 1, PREVIEW_USAGE);
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  const limits = readLimits(parsed.options);
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({
      commandId,
      expectedRevision,
      limits,
      projectId: parsed.positionals[0] ?? "",
    }),
  );
};

const invalidConfirmation = () =>
  new CliArgumentError("Invalid Project guard confirmation input.");

/**
 * Strict JSON on stdin: the preview's commandId, projectId,
 * expectedRevision, limits, inputDigest and proof, and nothing else.
 */
export const readGuardConfirm = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(parsed.positionals, 0, CONFIRM_USAGE);
  const stdin = context.io.stdin;
  if (!parsed.flags.has("--input-stdin") || stdin === undefined)
    throw invalidConfirmation();
  return recoverStdin(
    stdin({
      label: "Project guard confirmation",
      maxBytes: 8192,
      maxChunks: 32,
    }),
    invalidConfirmation,
  ).pipe(
    Effect.flatMap((text) => decodeJsonText(text, invalidConfirmation)),
    Effect.flatMap((input) =>
      Effect.try({
        catch: invalidConfirmation,
        try: () => projectGuardConfirmParametersSchema.parse(input),
      }),
    ),
  );
};
