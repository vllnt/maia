import { resolve } from "node:path";
import process from "node:process";

import type {
  ProtocolError,
  RemoteNodeInstallConfirmParameters,
  RemoteNodeInstallPreviewParameters,
  RemoteNodeInstallPreviewResult,
  RemoteNodeRecord,
  RemoteNodeRemoveConfirmParameters,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  reportError,
  requirePositionals,
} from "../command-line/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../local-node/index.js";

import { checkReachability } from "./reachability.js";
import { installedText, listText, planText, removedText } from "./text.js";

const ADD_USAGE =
  "maia node add <host> --release <maia-node.release.json> --node-runtime <node> [--name <name>] [--root <dir>] [--profile <name>] [--keep <2..8>] [--codex-bin <path>] [--claude-bin <path>] [--yes] [--command-id <id>]";
const REMOVE_USAGE =
  "maia node remove <name> [--purge] [--yes] [--command-id <id>]";
/** Each request long-polls this long, under the Node API's 5 s deadline. */
const WAIT_MS = 3500;
const PROBE_DEADLINE = Duration.minutes(3);
const JOB_DEADLINE = Duration.minutes(20);
const EXIT_UNAVAILABLE = 69;
const EXIT_TEMPORARY = 75;
const cancelled = (context: CommandContext): number => {
  context.io.stderr("Cancelled; nothing changed on the host.\n");
  return 1;
};

class NodeCommandError extends Data.TaggedError("NodeCommandError")<{
  readonly error: ProtocolError;
}> {}

/** The Node's result, or its error as a typed failure. */
const required = <TValue>(
  effect: CliNodeEffect<TValue>,
): Effect.Effect<TValue, NodeCommandError, Crypto.Crypto> =>
  Effect.flatMap(effect, (result: CliNodeResult<TValue>) =>
    result.ok
      ? Effect.succeed(result.value)
      : Effect.fail(new NodeCommandError({ error: result.error })),
  );

const operation = <TOperation>(value: TOperation | undefined): TOperation => {
  if (value === undefined)
    throw new CliArgumentError("Remote Nodes are unavailable in this CLI.");
  return value;
};

/** A registered name from a host: `ubuntu@10.0.0.5` becomes `10-0-0-5`. */
export const nameFromHost = (host: string): string => {
  const name = (host.split("@").at(-1) ?? "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, 63)
    .replace(/-+$/u, "");
  if (name === "")
    throw new CliArgumentError("Name the Node with --name <name>.");
  return name;
};

const readKeep = (value = "3"): number => {
  if (!/^[2-8]$/u.test(value))
    throw new CliArgumentError("--keep must be 2 to 8.");
  return Number(value);
};

const ADD_OPTIONS = new Set([
  "--claude-bin",
  "--codex-bin",
  "--command-id",
  "--keep",
  "--name",
  "--node-runtime",
  "--profile",
  "--release",
  "--root",
]);

const optionalBinaries = (options: ReadonlyMap<string, string>) => {
  const codexBin = options.get("--codex-bin");
  const claudeBin = options.get("--claude-bin");
  return {
    ...(claudeBin === undefined ? {} : { claudeBin }),
    ...(codexBin === undefined ? {} : { codexBin }),
  };
};

const readAdd = (tokens: readonly string[]) => {
  const { flags, options, positionals } = parseOptions(
    tokens,
    ADD_OPTIONS,
    new Set(["--yes"]),
  );
  requirePositionals(positionals, 1, ADD_USAGE);
  const host = positionals[0] ?? "";
  const release = options.get("--release");
  const runtime = options.get("--node-runtime");
  if (release === undefined || runtime === undefined)
    throw new CliArgumentError(`Usage: ${ADD_USAGE}`);
  return {
    commandId: options.get("--command-id"),
    parameters: {
      ...optionalBinaries(options),
      host,
      keep: readKeep(options.get("--keep")),
      name: options.get("--name") ?? nameFromHost(host),
      nodeRuntime: resolve(process.cwd(), runtime),
      profile: options.get("--profile") ?? "default",
      release: resolve(process.cwd(), release),
      root: options.get("--root") ?? "~/.maia",
    },
    yes: flags.has("--yes"),
  };
};

/** Asks the person to confirm; `--yes` confirms for a script. */
const confirmed = (
  context: CommandContext,
  question: string,
  yes: boolean,
): Effect.Effect<boolean, CliArgumentError> => {
  if (yes) return Effect.succeed(true);
  const { interactive, prompt } = context.io;
  if (interactive !== true || prompt === undefined || context.json)
    return Effect.fail(
      new CliArgumentError(
        "Confirm with --yes when no person is at a terminal.",
      ),
    );
  return Effect.map(prompt(`${question} [y/N] `), (answer) =>
    ["y", "yes"].includes((answer ?? "").toLowerCase()),
  );
};

const notSettled = () =>
  new NodeCommandError({
    error: {
      code: "deadline_exceeded",
      message:
        "The remote Node did not settle in time; maia node list shows where it stands.",
      retryable: true,
    },
  });

/** Repeats a long-polled request until its answer settles or the deadline passes. */
const repeatUntil = <TValue>(
  effect: Effect.Effect<TValue, NodeCommandError, Crypto.Crypto>,
  settled: (value: TValue) => boolean,
  deadline: Duration.Input,
) =>
  effect.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(250)),
      until: settled,
    }),
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () => Effect.fail(notSettled()),
    }),
  );

/** `--json` prints the lossless result; text keeps short lines a person or a model reads. */
const write = (
  context: CommandContext,
  output: { readonly command: string; readonly result: unknown },
  text: string,
) => {
  context.io.stdout(
    context.json ? `${JSON.stringify({ ok: true, result: output })}\n` : text,
  );
};

const exitFor = (node: RemoteNodeRecord): number => {
  if (node.state === "ready" || node.state === "removed") return 0;
  return node.error?.code === "blocked" ? EXIT_UNAVAILABLE : EXIT_TEMPORARY;
};

const previewUntilSettled = (
  context: CommandContext,
  parameters: RemoteNodeInstallPreviewParameters,
) => {
  const preview = operation(context.dependencies.previewRemoteNodeInstall);
  if (!context.json) context.io.stderr(`Probing ${parameters.host}…\n`);
  return repeatUntil(
    required(preview({ ...parameters, waitMs: WAIT_MS })),
    (result: RemoteNodeInstallPreviewResult) => result.state !== "probing",
    PROBE_DEADLINE,
  );
};

const install = (
  context: CommandContext,
  confirmation: RemoteNodeInstallConfirmParameters,
) => {
  const confirm = operation(context.dependencies.confirmRemoteNodeInstall);
  if (!context.json)
    context.io.stderr(
      `Installing on ${confirmation.host}; a first install takes about a minute…\n`,
    );
  return repeatUntil(
    required(confirm(confirmation)),
    (result) => result.node.state !== "installing",
    JOB_DEADLINE,
  );
};

const add = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readAdd(tokens);
    const commandId = yield* commandIdentifier(input.commandId);
    const parameters = { ...input.parameters, commandId };
    const preview = yield* previewUntilSettled(context, parameters);
    if (preview.state !== "ready" || !context.json)
      write(
        context,
        { command: "node.add", result: preview },
        planText(preview),
      );
    if (preview.state !== "ready") return EXIT_UNAVAILABLE;
    const question = `Install this plan on ${parameters.host} as ${parameters.name}?`;
    if (!(yield* confirmed(context, question, input.yes)))
      return cancelled(context);
    const { inputDigest, planDigest, proof } = preview;
    const result = yield* install(context, {
      ...parameters,
      inputDigest,
      planDigest,
      proof,
      waitMs: WAIT_MS,
    });
    write(context, { command: "node.add", result }, installedText(result.node));
    return exitFor(result.node);
  });

const list = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const { flags, positionals } = parseOptions(
      tokens,
      new Set(),
      new Set(["--all"]),
    );
    requirePositionals(positionals, 0, "maia node list [--all]");
    const listed = yield* required(
      operation(context.dependencies.listRemoteNodes)({
        includeRemoved: flags.has("--all"),
      }),
    );
    const nodes = yield* Effect.forEach(
      listed.nodes,
      (node) =>
        Effect.map(checkReachability(node), (reachability) => ({
          ...node,
          reachability,
        })),
      { concurrency: 4 },
    );
    write(
      context,
      { command: "node.list", result: { nodes } },
      listText(nodes),
    );
    return 0;
  });

const readRemove = (tokens: readonly string[]) => {
  const { flags, options, positionals } = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(["--purge", "--yes"]),
  );
  requirePositionals(positionals, 1, REMOVE_USAGE);
  return {
    commandId: options.get("--command-id"),
    name: positionals[0] ?? "",
    purge: flags.has("--purge"),
    yes: flags.has("--yes"),
  };
};

const removeQuestion = (node: RemoteNodeRecord, purge: boolean): string =>
  purge
    ? `Uninstall ${node.name} from ${node.host}:${node.root} and DELETE profile ${node.profile}'s state (its database)? Sign-ins there stay.`
    : `Uninstall ${node.name} from ${node.host}:${node.root}? Profile ${node.profile}'s state stays for a later add.`;

const registered = (context: CommandContext, name: string) =>
  Effect.flatMap(
    required(operation(context.dependencies.listRemoteNodes)({})),
    (listed) => {
      const node = listed.nodes.find((candidate) => candidate.name === name);
      return node === undefined
        ? Effect.fail(
            new CliArgumentError(`No remote Node is registered as ${name}.`),
          )
        : Effect.succeed(node);
    },
  );

const uninstall = (
  context: CommandContext,
  confirmation: RemoteNodeRemoveConfirmParameters,
) =>
  repeatUntil(
    required(
      operation(context.dependencies.confirmRemoteNodeRemove)(confirmation),
    ),
    (value) => value.node.state !== "removing",
    JOB_DEADLINE,
  );

const remove = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const input = readRemove(tokens);
    const node = yield* registered(context, input.name);
    const removal = {
      commandId: yield* commandIdentifier(input.commandId),
      expectedRevision: node.revision,
      name: node.name,
      purge: input.purge,
    };
    const preview = yield* required(
      operation(context.dependencies.previewRemoteNodeRemove)(removal),
    );
    const question = removeQuestion(node, input.purge);
    if (!(yield* confirmed(context, question, input.yes)))
      return cancelled(context);
    const { inputDigest, proof } = preview;
    const result = yield* uninstall(context, {
      ...removal,
      inputDigest,
      proof,
      waitMs: WAIT_MS,
    });
    write(
      context,
      { command: "node.remove", result },
      removedText(result.node),
    );
    return exitFor(result.node);
  });

const route = (tokens: readonly string[], context: CommandContext) => {
  const [action, ...rest] = tokens;
  if (action === "add") return add(rest, context);
  if (action === "list") return list(rest, context);
  if (action === "remove") return remove(rest, context);
  throw new CliArgumentError("Usage: maia node <add|list|remove>");
};

const failure = (error: unknown): ProtocolError => {
  if (error instanceof NodeCommandError) return error.error;
  const usage = error instanceof CliArgumentError;
  return {
    code: usage ? "invalid_argument" : "internal_error",
    message: usage ? error.message : "The node command failed.",
    retryable: false,
  };
};

/** `maia node add|list|remove`: the remote Nodes this Node installed over SSH. */
export const runNodeCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() => route(tokens, context)).pipe(
    Effect.catch((error: unknown) =>
      Effect.sync(() => reportError(failure(error), context)),
    ),
  );
