import { resolve } from "node:path";

import {
  nodeSnapshotRestoreConfirmParametersSchema,
  type NodeSnapshotRestorePreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  parseOptions,
  parseOptionsWith,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import { type CliNodeResult, commandIdentifier } from "../local-node/index.js";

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

const RESTORE_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--preview"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const RESTORE_PROMPT = {
  describe: (preview: NodeSnapshotRestorePreviewResult): string =>
    formatNodeSnapshotResult({ command: preview.method, result: preview }),
  question:
    "Replace this Node's store with this snapshot at the Node's next start?",
};

/** A piped or printed preview's confirmation and path: what the confirm takes. */
const confirmationOfPreview = (preview: object) =>
  confirmParameters(nodeSnapshotRestoreConfirmParametersSchema, {
    ...("confirmation" in preview &&
    typeof preview.confirmation === "object" &&
    preview.confirmation !== null
      ? preview.confirmation
      : {}),
    path: "path" in preview ? preview.path : undefined,
  });

type ParsedRestore = ReturnType<typeof parseOptionsWith>;

/** The two-phase mode and the snapshot path the restore tokens name. */
const restoreModeAndPath = (parsed: ParsedRestore, context: CommandContext) => {
  const previewOnly = parsed.options.get("--preview");
  if (previewOnly !== undefined && parsed.flags.size > 0)
    throw new CliArgumentError(
      "'--preview <path>' only previews; use '<path> --dry-run' or '<path> --yes'.",
    );
  const mode =
    previewOnly === undefined
      ? readTwoPhaseMode(parsed.flags, context)
      : "dry-run";
  requirePositionals(
    parsed.positionals,
    mode === "confirm-stdin" || previewOnly !== undefined ? 0 : 1,
  );
  const path = previewOnly ?? parsed.positionals[0] ?? "";
  if (mode !== "confirm-stdin" && path.length === 0)
    throw new CliArgumentError("Name the snapshot file to restore.");
  return { mode, path: resolve(process.cwd(), path) };
};

/**
 * `maia node snapshot restore <path>`: previews the restore, asks (or takes
 * `--yes`), then confirms it. The Node stages a checked copy and swaps it in
 * at its next start. `--dry-run` and REC-1a's `--preview <path>` stop at the
 * preview; `--confirm-stdin` confirms a preview piped from `--json --dry-run`.
 */
export const runNodeSnapshotRestore = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, RESTORE_OPTIONS);
    const { mode, path } = restoreModeAndPath(parsed, context);
    const { confirmNodeSnapshotRestore: confirm, previewNodeSnapshotRestore } =
      context.dependencies;
    if (confirm === undefined || previewNodeSnapshotRestore === undefined)
      return yield* missingClient();
    return yield* runTwoPhase({
      confirm: (preview: object) =>
        Effect.flatMap(confirmationOfPreview(preview), confirm),
      context,
      mode,
      preview: () =>
        Effect.flatMap(
          commandIdentifier(parsed.options.get("--command-id")),
          (commandId) => previewNodeSnapshotRestore({ commandId, path }),
        ),
      prompt: RESTORE_PROMPT,
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });
