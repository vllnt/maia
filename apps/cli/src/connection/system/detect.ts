import {
  detectedReadinessOf,
  EXECUTOR_READINESS,
  type ExecutorAccount,
  executorAccountOf,
} from "@maiaos/client-core/status-tone";
import type { ConnectionDetectResult, DetectedExecutor } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import {
  type CommandContext,
  type CommandEffect,
  parseOptions,
  requirePositionals,
  toneText,
} from "../../command-line/index.js";
import {
  nodeLocal,
  reportSetupFailure,
  required,
  write,
} from "../node-call/index.js";

const markBinary = <
  TItem extends { readonly binary: DetectedExecutor["binary"] },
>(
  item: TItem,
) => (item.binary.found ? { ...item, binary: nodeLocal(item.binary) } : item);

const markDetected = (detected: ConnectionDetectResult) => ({
  ...detected,
  executors: detected.executors.map(markBinary),
  ...(detected.integrations === undefined
    ? {}
    : { integrations: detected.integrations.map(markBinary) }),
});

const signIn = (item: DetectedExecutor): string => {
  if (item.endpoint !== undefined)
    return `custom endpoint ${item.endpoint.host} (${item.endpoint.credential === "helper" ? "credential helper" : "key variable"})`;
  const kind = item.accountKind === undefined ? "" : ` (${item.accountKind})`;
  if (item.auth === "vendor-login") return `signed in${kind}`;
  return item.auth === "none" ? "signed out" : "sign-in unknown";
};

type Upkeep = NonNullable<DetectedExecutor["upkeep"]>;

const APPROVED_BUILD = {
  unknown: "not checked",
  yes: "launches",
} as const;

const PROPOSALS = {
  ["approve-installed"]: (command: string) =>
    `the installed build is not the approved one; review it with '${command}'`,
  ["update-available"]: (command: string) =>
    `a newer version is out; update with '${command}' (Maia never runs the vendor's updater)`,
} as const satisfies Record<
  NonNullable<Upkeep["proposal"]>["kind"],
  (command: string) => string
>;

const newestText = (available: Upkeep["available"]): string =>
  available === undefined
    ? "not checked; run 'maia connection detect --refresh'"
    : `${available.version} on the npm registry, a proxy for the vendor's own channel (checked ${available.checkedAt})`;

const upkeepText = ({ upkeep }: DetectedExecutor): readonly string[] => {
  if (upkeep === undefined) return [];
  const { approved, available, policy, proposal } = upkeep;
  return [
    `  newest version: ${newestText(available)}; update policy: ${policy}`,
    ...(approved === undefined
      ? []
      : [
          `  approved build: ${approved.version === undefined ? "" : `${approved.version} `}${APPROVED_BUILD[approved.launchable]}`,
        ]),
    ...(proposal === undefined
      ? []
      : [`  next: ${PROPOSALS[proposal.kind](proposal.command)}`]),
  ];
};

/** What a CLI's status reads: the Node's accounts, the clock and whether to colour it. */
type Standing = {
  readonly accounts: readonly ExecutorAccount[];
  readonly color: boolean;
  readonly now: number;
};

/** Where the CLI stands with Maia, from the same account and in the words and tone the web app shows. */
const readinessText = (
  item: DetectedExecutor,
  { accounts, color, now }: Standing,
): string => {
  const { label, tone } =
    EXECUTOR_READINESS[
      detectedReadinessOf(item, executorAccountOf(item, accounts), now)
    ];
  return toneText(label, tone, color);
};

const detectedText = (item: DetectedExecutor, standing: Standing): string => {
  if (!item.binary.found)
    return `${item.executor}: ${readinessText(item, standing)}\n`;
  const { onNodePath, path, version } = item.binary;
  const account =
    item.connection === undefined
      ? "no system-default account"
      : `account ${item.connection.name} (${item.connection.state})`;
  return [
    `${item.executor} ${version ?? "(version unknown)"} ${path}${onNodePath ? "" : " (not on the Node's PATH)"}: ${readinessText(item, standing)}`,
    `  ${signIn(item)}; ${account}; executable ${item.executableApproved ? "approved" : "not approved"}`,
    ...(item.endpoint?.credential === "helper" && item.connection === undefined
      ? [
          "  next: 'maia setup' uses it with the CLI's own config; Maia keeps no key",
        ]
      : []),
    ...(item.endpoint?.hint === undefined
      ? []
      : [`  for worker Sessions: ${item.endpoint.hint}`]),
    ...upkeepText(item),
    "",
  ].join("\n");
};

type DetectedIntegration = NonNullable<
  ConnectionDetectResult["integrations"]
>[number];

/** pi signs in through a gateway account, so its line names the binary and its approval alone. */
const integrationText = ({
  binary,
  executableApproved,
  executor,
}: DetectedIntegration): string =>
  binary.found
    ? `${executor} ${binary.path}${binary.onNodePath ? "" : " (not on the Node's PATH)"}: executable ${executableApproved ? "approved" : "not approved"}; signs in through a gateway account\n`
    : `${executor}: not installed\n`;

const detectionText = (
  detected: ConnectionDetectResult,
  standing: Standing,
): string =>
  [
    ...detected.executors.map((item) => detectedText(item, standing)),
    ...(detected.integrations ?? []).map(integrationText),
  ].join("");

/** Asks the registry first; for a CLI it does not answer, detection shows the last answer. */
const refreshNewest = (context: CommandContext) =>
  required(context.dependencies.refreshConnectionUpkeep?.({})).pipe(
    Effect.map(({ executors }) =>
      executors
        .filter((item) => !item.refreshed)
        .map((item) => `a newer ${item.executor} version`),
    ),
    Effect.catch(() => Effect.succeed(["newer versions"])),
    Effect.map((unchecked) => {
      if (unchecked.length > 0)
        context.io.stderr(
          unchecked
            .map(
              (what) =>
                `Could not check for ${what}; showing the last answer.\n`,
            )
            .join(""),
        );
    }),
  );

/**
 * `maia connection detect [--refresh]`: what the Node sees of the installed
 * CLIs. `--refresh` first asks the public registry for the newest versions.
 */
export const runConnectionDetect = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(), new Set(["--refresh"]));
    requirePositionals(parsed.positionals, 0);
    if (parsed.flags.has("--refresh")) yield* refreshNewest(context);
    const detected: ConnectionDetectResult = yield* required(
      context.dependencies.detectConnections?.({
        includeIntegrations: true,
        upkeep: true,
      }),
    );
    // The status reads the account a Session would run on, as web does.
    const { items: accounts } = yield* required(
      context.dependencies.listConnections?.({ limit: 100 }),
    );
    const standing: Standing = {
      accounts,
      color: context.io.color === true,
      now: yield* Clock.currentTimeMillis,
    };
    write(
      context,
      { command: "connection.detect", result: markDetected(detected) },
      detectionText(detected, standing),
    );
    return 0;
  }).pipe(Effect.catch(reportSetupFailure(context)));
