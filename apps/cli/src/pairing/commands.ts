import { resolve } from "node:path";

import {
  pairingConfirmParametersSchema,
  type PairingPreviewParameters,
  type PairingPreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  fields,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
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
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";
import { commandIdentifier } from "../local-node/index.js";
import type {
  ForgottenNode,
  PairedNode,
  PairedNodeCliDependencies,
} from "../paired-node/index.js";

import type { PairingCliDependencies } from "./client.js";
import {
  type CliPairingResult,
  formatPairingResult,
  type PairingResult,
} from "./output.js";

/** What the pairing leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<PairedNodeCliDependencies> &
    PairingCliDependencies & {
      /** The Nodes registered over SSH, whose names a paired Node may not take. */
      readonly listRemoteNodes?: (
        input: Record<string, never>,
      ) => CliNodeEffect<{
        readonly nodes: readonly { readonly name: string }[];
      }>;
    };
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<PairingResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value): CliPairingResult => ({
        command: value.method,
        result: value,
      }),
      toText: formatPairingResult,
    });

const missingClient = () =>
  new CliArgumentError("Pairing is unavailable: the CLI has no Node client.");

/** `maia node pair list`. */
export const runPairList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    const { showPairings } = context.dependencies;
    if (showPairings === undefined) return yield* missingClient();
    return write(context)(yield* showPairings());
  });

const CHANGE_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--role"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const ROLES = ["operator", "reader"] as const;

const readRole = (value: string | undefined) => {
  const role = ROLES.find((candidate) => candidate === value);
  if (role === undefined)
    throw new CliArgumentError(
      "Pairing takes --role operator or --role reader.",
    );
  return role;
};

type Change = PairingPreviewParameters["change"];

/** The change this run previews: the role of a new pairing, or the pairing a revocation ends. */
const readChange = (parsed: ParsedOptions, kind: Change["kind"]): Change => {
  if (kind === "create") {
    requirePositionals(parsed.positionals, 0);
    return { kind, role: readRole(parsed.options.get("--role")) };
  }
  requirePositionals(parsed.positionals, 1);
  return { kind, pairingId: parsed.positionals[0] ?? "" };
};

/** A piped preview carries its own change, so no argument may name another. */
const requirePipedPreviewAlone = (parsed: ParsedOptions): void => {
  requirePositionals(parsed.positionals, 0);
  if (parsed.options.has("--role"))
    throw new CliArgumentError(
      "The piped preview carries the role: drop '--role'.",
    );
};

type ConfirmPairing = PairingCliDependencies["confirmPairing"];
type PreviewPairing = PairingCliDependencies["previewPairing"];

/** A preview confirms through the leaf of its own change: `revoke` cannot mint a code. */
const confirmOwnChange =
  (kind: Change["kind"], confirmPairing: ConfirmPairing) => (preview: object) =>
    Effect.flatMap(
      confirmParameters(pairingConfirmParametersSchema, preview),
      (parameters) =>
        parameters.change.kind === kind
          ? confirmPairing(parameters)
          : Effect.fail(
              new CliArgumentError(
                `The piped preview is ${kind === "create" ? "a revocation" : "a new pairing"}; confirm it with 'maia node pair${kind === "create" ? " revoke" : ""} --confirm-stdin'.`,
              ),
            ),
    );

const previewChange = (
  parsed: ParsedOptions,
  kind: Change["kind"],
  previewPairing: PreviewPairing,
) =>
  Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      previewPairing({ change: readChange(parsed, kind), commandId }),
  );

const promptFor = (kind: Change["kind"]) => ({
  describe: (preview: PairingPreviewResult) =>
    formatPairingResult({ command: preview.method, result: preview }),
  question:
    kind === "create"
      ? "Mint this one-time code, and show it here once?"
      : "Revoke this pairing, so its credential stops working?",
});

const runChange = (
  tokens: readonly string[],
  context: CommandContext,
  kind: Change["kind"],
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, CHANGE_OPTIONS);
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") requirePipedPreviewAlone(parsed);
    else readChange(parsed, kind);
    const { confirmPairing, previewPairing } = context.dependencies;
    if (confirmPairing === undefined || previewPairing === undefined)
      return yield* missingClient();
    return yield* runTwoPhase({
      confirm: confirmOwnChange(kind, confirmPairing),
      context,
      mode,
      preview: () => previewChange(parsed, kind, previewPairing),
      prompt: promptFor(kind),
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

/** `maia node pair --role <operator|reader>`. */
export const runPair = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runChange(tokens, context, "create");

/** `maia node pair revoke <pairing-id>`. */
export const runPairRevoke = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => runChange(tokens, context, "revoke");

const REDEEM_OPTIONS: OptionSpec = {
  allowed: new Set(["--client", "--command-id", "--credential-file", "--name"]),
  allowedFlags: new Set(["--code-stdin"]),
  repeatable: new Set(),
};

/** A code is 43 characters; the bound leaves room for a line break and no more. */
const CODE_INPUT = { label: "pairing code", maxBytes: 128, maxChunks: 8 };

const requiredOption = (parsed: ParsedOptions, name: string): string => {
  const value = parsed.options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

/** The one-time code arrives on standard input, never in the arguments a process list or shell history keeps. */
const readCode = (context: CommandContext) =>
  Effect.gen(function* () {
    if (context.io.stdin === undefined)
      return yield* new CliArgumentError("Standard input is unavailable.");
    return (yield* context.io.stdin(CODE_INPUT)).trim();
  });

/** Where a redemption keeps its credential: a new file it names, or this profile's paired Nodes under a name. */
type Keeping =
  | { readonly credentialPath: string; readonly kind: "file" }
  | { readonly kind: "name"; readonly name: string };

const keepingOf = (parsed: ParsedOptions, context: CommandContext): Keeping => {
  const file = parsed.options.get("--credential-file");
  const name = parsed.options.get("--name");
  if ((file === undefined) === (name === undefined))
    throw new CliArgumentError(
      "Pass one of '--credential-file <path>' and '--name <name>'.",
    );
  return name === undefined
    ? {
        credentialPath: resolve(context.io.cwd ?? ".", file ?? ""),
        kind: "file",
      }
    : { kind: "name", name };
};

/** What one redemption sends: the code from standard input, and where its credential goes. */
const readRedemption = (parsed: ParsedOptions, context: CommandContext) =>
  Effect.gen(function* () {
    if (!parsed.flags.has("--code-stdin"))
      return yield* new CliArgumentError("Option '--code-stdin' is required.");
    const keeping = keepingOf(parsed, context);
    const clientId = requiredOption(parsed, "--client");
    const code = yield* readCode(context);
    const commandId = yield* commandIdentifier(
      parsed.options.get("--command-id"),
    );
    const origin = parsed.positionals[0] ?? "";
    return { keeping, request: { clientId, code, commandId, origin } };
  });

const missingStore = () =>
  new CliArgumentError("Paired Nodes are unavailable in this CLI binding.");

const pairedText = (node: PairedNode): string =>
  fields([
    ["Node", node.name],
    ["Origin", node.origin],
    ["Role", node.role],
    ["Pairing", node.pairingId],
    ["Expires", node.expiresAt],
    [
      "Note",
      `Reach it with --node ${node.name}; maia node list and the reads of every Node include it.`,
    ],
  ]);

/** Whether a Node registered over SSH holds `name`; a registry this machine cannot read leaves the clash to the reads of every Node, which refuse it. */
const registeredAs = (context: CommandContext, name: string) =>
  Effect.gen(function* () {
    const { listRemoteNodes } = context.dependencies;
    if (listRemoteNodes === undefined) return false;
    const listed = yield* listRemoteNodes({});
    return listed.ok && listed.value.nodes.some((node) => node.name === name);
  });

/** Redeems into this profile's paired Nodes, where `--node <name>` finds the Node. */
const redeemAsNode = (
  context: CommandContext,
  { clientId, code, commandId, origin }: RedeemRequest,
  name: string,
) =>
  Effect.gen(function* () {
    const { addPairedNode } = context.dependencies;
    if (addPairedNode === undefined) return yield* missingStore();
    if (yield* registeredAs(context, name))
      return yield* new CliArgumentError(
        `A Node registered over SSH is named ${name}: pair this one under another name, or remove that one first with 'maia node remove ${name}'.`,
      );
    const result = yield* addPairedNode({
      clientId,
      code,
      commandId,
      name,
      origin,
    });
    return writeNodeResult(result, context, {
      toResult: (value) => ({ command: "node.pairing.redeem", result: value }),
      toText: ({ result: value }) => pairedText(value),
    });
  });

type RedeemRequest = Effect.Success<
  ReturnType<typeof readRedemption>
>["request"];

/**
 * `maia node pair redeem <origin> --client <id> (--credential-file <path> |
 * --name <name>) --code-stdin`: runs on the client's machine, which holds the
 * code. A credential file is new and the owner alone can read it; a name
 * keeps the Node in this profile's paired Nodes, which `--node <name>`, `node
 * list` and the reads of every Node reach over HTTP.
 */
export const runPairRedeem = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, REDEEM_OPTIONS);
    requirePositionals(parsed.positionals, 1);
    const { keeping, request } = yield* readRedemption(parsed, context);
    if (keeping.kind === "name")
      return yield* redeemAsNode(context, request, keeping.name);
    const { redeemPairing } = context.dependencies;
    if (redeemPairing === undefined) return yield* missingClient();
    const { credentialPath } = keeping;
    const result = yield* redeemPairing({ ...request, credentialPath });
    return write(context)(
      result.ok
        ? {
            ok: true,
            value: { ...result.value, credentialFile: credentialPath },
          }
        : result,
    );
  });

const removedText = (node: ForgottenNode): string =>
  "pairingId" in node
    ? `Removed ${node.name} from this machine. Pairing ${node.pairingId} stays valid on that Node until ${node.expiresAt}: a person there revokes it with 'maia node pair revoke ${node.pairingId}'.\n`
    : `Removed ${node.name} from this machine. Its record could not be read: a person on that Node finds the pairing with 'maia node pair list' and revokes it.\n`;

/** `maia node pair remove <name>`: this machine drops a paired Node's record and credential. */
export const runPairRemove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(), new Set());
    requirePositionals(parsed.positionals, 1);
    const { forgetPairedNode } = context.dependencies;
    if (forgetPairedNode === undefined) return yield* missingStore();
    const result = yield* forgetPairedNode(parsed.positionals[0] ?? "");
    return writeNodeResult(result, context, {
      toResult: (value) => ({ command: "node.pair.remove", result: value }),
      toText: ({ result: value }) => removedText(value),
    });
  });
