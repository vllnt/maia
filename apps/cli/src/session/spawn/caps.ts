import {
  type LocalNodeCallResult,
  SESSION_SPAWN_CAP_BOUNDS,
  type SessionSpawnCaps,
  sessionSpawnCapsConfirmParametersSchema,
  type SessionSpawnCapsRecord,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  fields,
  type NodeResultPresenter,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  readExpectedRevision,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import { type CliNodeCall, commandIdentifier } from "../../local-node/index.js";

type Shown = LocalNodeCallResult<"session.spawn-caps.show">;
type Previewed = LocalNodeCallResult<"session.spawn-caps.preview">;
type Confirmed = LocalNodeCallResult<"session.spawn-caps.confirm">;

/** The part of the CLI's context the caps leaves read: where they write and the Node they address. */
export type CapsContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

/** A change names all three caps: a confirmed change replaces them together. */
const CAP_OPTIONS = {
  concurrency: "--max-concurrency",
  depth: "--max-depth",
  fanOut: "--max-fan-out",
} as const satisfies Record<keyof SessionSpawnCaps, string>;

const SET_OPTIONS: OptionSpec = {
  allowed: new Set([
    "--command-id",
    "--expected-revision",
    ...Object.values(CAP_OPTIONS),
  ]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const SHOW_OPTIONS: OptionSpec = {
  allowed: new Set(),
  allowedFlags: new Set(),
  repeatable: new Set(),
};

const callOf = (context: CapsContext): CliNodeCall => {
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Spawn caps are unavailable.");
  return call;
};

/** An integer inside the SDK's bounds of `cap`; the Node checks it again. */
const readCap = (
  options: ReadonlyMap<string, string>,
  cap: keyof SessionSpawnCaps,
): number => {
  const option = CAP_OPTIONS[cap];
  const value = options.get(option) ?? "";
  const { maximum, minimum } = SESSION_SPAWN_CAP_BOUNDS[cap];
  const parsed = /^\d{1,3}$/u.test(value) ? Number(value) : 0;
  if (parsed < minimum || parsed > maximum)
    throw new CliArgumentError(
      `Option '${option}' must be an integer from ${String(minimum)} to ${String(maximum)}.`,
    );
  return parsed;
};

const capsEntries = (record: SessionSpawnCapsRecord) =>
  [
    ["Depth", String(record.caps.depth)],
    ["Fan-out", String(record.caps.fanOut)],
    ["Concurrency", String(record.caps.concurrency)],
    ["Revision", record.revision],
    ["Source", record.source],
  ] as const;

const shown: NodeResultPresenter<
  Shown,
  { readonly command: "session.spawn-caps.show"; readonly result: Shown }
> = {
  toResult: (value) => ({ command: "session.spawn-caps.show", result: value }),
  toText: ({ result }) => fields(capsEntries(result.caps)),
};

const previewText = (preview: Previewed): string =>
  fields([
    [
      "Depth",
      `${String(preview.current.caps.depth)} -> ${String(preview.caps.depth)}`,
    ],
    [
      "Fan-out",
      `${String(preview.current.caps.fanOut)} -> ${String(preview.caps.fanOut)}`,
    ],
    [
      "Concurrency",
      `${String(preview.current.caps.concurrency)} -> ${String(preview.caps.concurrency)}`,
    ],
    ["Revision", preview.expectedRevision],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

const previewed: NodeResultPresenter<
  Previewed,
  { readonly command: "session.spawn-caps.preview"; readonly result: Previewed }
> = {
  toResult: (value) => ({
    command: "session.spawn-caps.preview",
    result: value,
  }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Confirmed,
  { readonly command: "session.spawn-caps.confirm"; readonly result: Confirmed }
> = {
  toResult: (value) => ({
    command: "session.spawn-caps.confirm",
    result: value,
  }),
  toText: ({ result }) =>
    fields([
      ...capsEntries(result.caps),
      ["Receipt", result.receipt.receiptId],
      ["Delivery", result.delivery],
    ]),
};

/** `maia session spawn-caps show`: the caps the addressed Node holds every spawned child to. */
export const runSessionSpawnCapsShow = (
  tokens: readonly string[],
  context: CapsContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    requirePositionals(parseOptionsWith(tokens, SHOW_OPTIONS).positionals, 0);
    const result = yield* callOf(context)("session.spawn-caps.show", {});
    return writeNodeResult(result, context, shown);
  });

const readChange = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 0);
  const expectedRevision = readExpectedRevision(
    parsed.options.get("--expected-revision"),
  );
  const caps = {
    concurrency: readCap(parsed.options, "concurrency"),
    depth: readCap(parsed.options, "depth"),
    fanOut: readCap(parsed.options, "fanOut"),
  };
  return Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ caps, commandId, expectedRevision }),
  );
};

/** The two-phase mode; a piped preview carries everything, so it takes no other input. */
const readSetMode = (parsed: ParsedOptions, context: CapsContext) => {
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (
    mode === "confirm-stdin" &&
    (parsed.positionals.length > 0 || parsed.options.size > 0)
  )
    throw new CliArgumentError(
      "A piped preview carries its caps, revision and command ID: give '--confirm-stdin' alone.",
    );
  return mode;
};

/**
 * `maia session spawn-caps set --max-depth <n> --max-fan-out <n>
 * --max-concurrency <n> --expected-revision <rev>`: the Node previews the new
 * caps beside the current ones, then a person confirms; raising a cap never
 * happens without that confirmation.
 */
export const runSessionSpawnCapsSet = (
  tokens: readonly string[],
  context: CapsContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, SET_OPTIONS);
  const mode = readSetMode(parsed, context);
  const call = callOf(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(sessionSpawnCapsConfirmParametersSchema, preview, [
          "current",
        ]),
        (confirmation) => call("session.spawn-caps.confirm", confirmation),
      ),
    context,
    mode,
    preview: () =>
      Effect.flatMap(readChange(parsed), (change) =>
        call("session.spawn-caps.preview", change),
      ),
    prompt: {
      describe: previewText,
      question: "Set these spawn caps?",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};
