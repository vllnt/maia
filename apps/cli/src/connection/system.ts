import type {
  ConnectionDetectResult,
  ConnectionSystemConfirmResult,
  ConnectionSystemPreviewResult,
  DetectedExecutor,
  ProtocolError,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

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

const SETUP_USAGE =
  "maia setup [--max-sessions <1..16>] [--yes] [--command-id <id>]";
class SetupNodeError extends Data.TaggedError("SetupNodeError")<{
  readonly error: ProtocolError;
}> {}

const required = <TValue>(
  effect: CliNodeEffect<TValue> | undefined,
): Effect.Effect<TValue, CliArgumentError | SetupNodeError, Crypto.Crypto> =>
  effect === undefined
    ? Effect.fail(new CliArgumentError("Connections are unavailable."))
    : Effect.flatMap(effect, (result: CliNodeResult<TValue>) =>
        result.ok
          ? Effect.succeed(result.value)
          : Effect.fail(new SetupNodeError({ error: result.error })),
      );

const write = (
  context: CommandContext,
  output: { readonly command: string; readonly result: unknown },
  text: string,
) => {
  context.io.stdout(
    context.json ? `${JSON.stringify({ ok: true, result: output })}\n` : text,
  );
};

/**
 * Paths name files on the Node's own machine: `--json` keeps them for a
 * local caller and marks each `pathScope: "node-local"`, so a caller on
 * another machine knows not to open them.
 */
const nodeLocal = <TValue extends { readonly path: string }>(
  value: TValue,
) => ({
  ...value,
  pathScope: "node-local" as const,
});

const markDetected = (detected: ConnectionDetectResult) => ({
  ...detected,
  executors: detected.executors.map((item) =>
    item.binary.found ? { ...item, binary: nodeLocal(item.binary) } : item,
  ),
});

const markPreview = (preview: ConnectionSystemPreviewResult) => ({
  ...preview,
  items: preview.items.map((item) =>
    item.executable === undefined
      ? item
      : { ...item, executable: nodeLocal(item.executable) },
  ),
});

const signIn = (item: DetectedExecutor): string => {
  if (item.endpoint !== undefined)
    return `custom endpoint ${item.endpoint.host} (${item.endpoint.credential === "helper" ? "credential helper" : "key variable"})`;
  const kind = item.accountKind === undefined ? "" : ` (${item.accountKind})`;
  if (item.auth === "vendor-login") return `signed in${kind}`;
  return item.auth === "none" ? "signed out" : "sign-in unknown";
};

const detectedText = (item: DetectedExecutor): string => {
  if (!item.binary.found) return `${item.executor}: not installed\n`;
  const { onNodePath, path, version } = item.binary;
  const account =
    item.connection === undefined
      ? "no system-default account"
      : `account ${item.connection.name} (${item.connection.state})`;
  return [
    `${item.executor} ${version ?? "(version unknown)"} ${path}${onNodePath ? "" : " (not on the Node's PATH)"}`,
    `  ${signIn(item)}; ${account}; executable ${item.executableApproved ? "approved" : "not approved"}`,
    ...(item.endpoint?.hint === undefined ? [] : [`  ${item.endpoint.hint}`]),
    "",
  ].join("\n");
};

/** `maia connection detect`: what the Node sees of the installed CLIs. */
export const runConnectionDetect = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(tokens, 0, "maia connection detect");
    const detected: ConnectionDetectResult = yield* required(
      context.dependencies.detectConnections?.({}),
    );
    write(
      context,
      { command: "connection.detect", result: markDetected(detected) },
      detected.executors.map(detectedText).join(""),
    );
    return 0;
  }).pipe(Effect.catch(reportSetupFailure(context)));

type SetupItem = ConnectionSystemPreviewResult["items"][number];

const SKIPPED = new Map<NonNullable<SetupItem["reason"]>, string>([
  ["approval-unavailable", "this Node cannot approve vendor executables"],
  ["auth-unknown", "Maia could not read its sign-in"],
  [
    "env-key-endpoint",
    "its custom endpoint reads a key variable, which Maia Sessions do not pass",
  ],
  ["missing", "not installed"],
  ["name-taken", "the default account names are taken"],
  [
    "not-on-node-path",
    "not on the Node's PATH; start the Node from a shell that finds it",
  ],
  [
    "settings-endpoint",
    "its custom endpoint lives in ~/.claude/settings.json, which Maia's Claude Sessions do not load",
  ],
  ["signed-out", "signed out; sign in with the CLI itself first"],
]);

const skipText = (item: SetupItem): string =>
  `${SKIPPED.get(item.reason ?? "missing") ?? ""}${item.endpoint?.hint === undefined ? "" : `; ${item.endpoint.hint}`}`;

const itemText = (item: SetupItem): string => {
  if (item.reason !== undefined)
    return `  ${item.executor}: skipped, ${skipText(item)}\n`;
  const { connection, endpoint, executable, executor } = item;
  const account =
    connection?.action === "create"
      ? `create account ${connection.name} (system default, ${String(connection.maxConcurrentSessions)} Sessions)`
      : `use account ${connection?.name ?? ""}`;
  const approval =
    executable?.action === "approve"
      ? `approve ${executable.path}`
      : "executable already approved";
  const through = endpoint === undefined ? "" : `, through ${endpoint.host}`;
  return `  ${executor} ${executable?.version ?? ""}: ${account}; ${approval}${through}\n`;
};

const hasWork = (item: SetupItem): boolean =>
  item.connection?.action === "create" || item.executable?.action === "approve";

const previewText = (preview: ConnectionSystemPreviewResult): string =>
  `Maia uses the installed CLIs as they are, with your own login and config:\n${preview.items.map(itemText).join("")}`;

const confirmedText = (result: ConnectionSystemConfirmResult): string =>
  result.items
    .map(
      (item) =>
        `${item.executor}: account ${item.connection.name} (${item.connection.connectionId})${item.connectionReceipt === undefined ? "" : ", created"}${item.approvalReceipt === undefined ? "" : ", executable approved"}\n`,
    )
    .join("") || "Nothing changed.\n";

const readSetup = (tokens: readonly string[]) => {
  const { flags, options, positionals } = parseOptions(
    tokens,
    new Set(["--command-id", "--max-sessions"]),
    new Set(["--yes"]),
  );
  requirePositionals(positionals, 0, SETUP_USAGE);
  const sessions = options.get("--max-sessions");
  if (sessions !== undefined && !/^(?:[1-9]|1[0-6])$/u.test(sessions))
    throw new CliArgumentError("--max-sessions must be 1 to 16.");
  return {
    commandId: options.get("--command-id"),
    ...(sessions === undefined
      ? {}
      : { maxConcurrentSessions: Number(sessions) }),
    yes: flags.has("--yes"),
  };
};

/** Asks the person to confirm; `--yes` confirms for a script. */
const confirmed = (
  context: CommandContext,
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
  return Effect.map(prompt("Use them? [y/N] "), (answer) =>
    ["y", "yes"].includes((answer ?? "").toLowerCase()),
  );
};

const confirm = (
  context: CommandContext,
  preview: ConnectionSystemPreviewResult,
  maxConcurrentSessions: number | undefined,
) =>
  required(
    context.dependencies.confirmSystemConnections?.({
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      ...(maxConcurrentSessions === undefined ? {} : { maxConcurrentSessions }),
      proof: preview.proof,
    }),
  );

const preview = (
  context: CommandContext,
  input: ReturnType<typeof readSetup>,
) =>
  Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
    required(
      context.dependencies.previewSystemConnections?.({
        commandId,
        ...(input.maxConcurrentSessions === undefined
          ? {}
          : { maxConcurrentSessions: input.maxConcurrentSessions }),
      }),
    ),
  );

/** Shows a plan with nothing to confirm: done when a CLI is in use, unavailable otherwise. */
/**
 * A plan with nothing to confirm: done when a CLI is in use, otherwise a
 * `resource_not_found` failure (exit 66) whose message lists why setup
 * skipped each CLI, so the exit code and `ok` always agree.
 */
const settled = (
  context: CommandContext,
  plan: ConnectionSystemPreviewResult,
): number => {
  if (plan.items.some((item) => item.reason === undefined)) {
    write(
      context,
      { command: "setup", result: { preview: markPreview(plan) } },
      `${previewText(plan)}Already set up.\n`,
    );
    return 0;
  }
  if (!context.json) context.io.stdout(previewText(plan));
  const reasons = plan.items
    .map((item) => `${item.executor} ${skipText(item)}`)
    .join("; ");
  return reportError(
    {
      code: "resource_not_found",
      message: `No installed CLI is usable: ${reasons}.`,
      retryable: false,
    },
    context,
  );
};

/** `maia setup`: detect, show what Maia will use, confirm, then set it up. */
export const runSetupCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readSetup(tokens);
    const plan = yield* preview(context, input);
    if (!plan.items.some(hasWork)) return settled(context, plan);
    if (!context.json) context.io.stdout(previewText(plan));
    if (!(yield* confirmed(context, input.yes))) {
      context.io.stderr("Cancelled; nothing changed.\n");
      return 1;
    }
    const result = yield* confirm(context, plan, input.maxConcurrentSessions);
    write(
      context,
      { command: "setup", result: { preview: markPreview(plan), result } },
      confirmedText(result),
    );
    return 0;
  }).pipe(Effect.catch(reportSetupFailure(context)));

const reportSetupFailure = (context: CommandContext) => (error: unknown) =>
  Effect.sync(() =>
    reportError(
      error instanceof SetupNodeError
        ? error.error
        : {
            code:
              error instanceof CliArgumentError
                ? "invalid_argument"
                : "internal_error",
            message:
              error instanceof CliArgumentError
                ? error.message
                : "The setup command failed.",
            retryable: false,
          },
      context,
    ),
  );
