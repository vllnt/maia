import {
  detectedReadinessOf,
  EXECUTOR_READINESS,
  type ExecutorAccount,
  executorAccountOf,
} from "@maiaos/client-core/status-tone";
import {
  type ConnectionDetectResult,
  type ConnectionExecutor,
  connectionSystemConfirmParametersSchema,
  type ConnectionSystemConfirmResult,
  type ConnectionSystemPreviewResult,
  connectionUpkeepConfirmParametersSchema,
  type ConnectionUpkeepConfirmResult,
  type ConnectionUpkeepPreviewResult,
  type DetectedExecutor,
  EXECUTOR_IDS,
  type HarnessChangeBlockedReason,
  harnessInstallConfirmParametersSchema,
  type HarnessInstallConfirmResult,
  type HarnessInstallPreviewResult,
  harnessUpdateConfirmParametersSchema,
  type HarnessUpdateConfirmResult,
  type HarnessUpdatePreviewResult,
} from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import {
  askToConfirm,
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  EXIT_CANCELLED,
  exitCodeOf,
  jsonLine,
  type ParsedOptions,
  parseOptions,
  promptOrRefuse,
  readPipedPreview,
  reportError,
  requestedTwoPhaseMode,
  requirePositionals,
  toneText,
  TWO_PHASE_FLAGS,
  writeSuccess,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

import {
  personError,
  pipedPlan,
  planSetup,
  planText,
  readSetupFile,
  type SetupFile,
  type SetupPlan as FilePlan,
  type SetupProject,
} from "./setup-file.js";
import {
  applyProject,
  type ProjectApplied,
  projectAppliedText,
  readProject,
  recheckProject,
  required,
  SetupNodeError,
} from "./setup-project.js";

const write = (
  context: CommandContext,
  output: { readonly command: string; readonly result: unknown },
  text: string,
) => {
  context.io.stdout(
    context.json ? jsonLine({ ok: true, result: output }) : text,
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

/**
 * The Node's preview and what the CLI adds: notes on a requested cap it
 * cannot apply, and the plan: each step, the Project's too, and one digest.
 */
type SetupPlan = ConnectionSystemPreviewResult & {
  readonly notes?: readonly string[];
  readonly plan: FilePlan;
};

const markExecutable = <
  TItem extends { readonly executable?: { readonly path: string } },
>(
  item: TItem,
) =>
  item.executable === undefined
    ? item
    : { ...item, executable: nodeLocal(item.executable) };

const markPreview = (preview: SetupPlan) => ({
  ...preview,
  items: preview.items.map(markExecutable),
  ...(preview.integrations === undefined
    ? {}
    : { integrations: preview.integrations.map(markExecutable) }),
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

type SetupItem = ConnectionSystemPreviewResult["items"][number];
type IntegrationItem = NonNullable<
  ConnectionSystemPreviewResult["integrations"]
>[number];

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

const skipText = (item: IntegrationItem | SetupItem): string => {
  const hint = "endpoint" in item ? item.endpoint?.hint : undefined;
  return `${SKIPPED.get(item.reason ?? "missing") ?? ""}${hint === undefined ? "" : `; ${hint}`}`;
};

/**
 * Why setup skipped a CLI, with the command its plan step names for a
 * person (`claude auth login`, say), so a `--json` refusal says what to run
 * as the text plan does.
 */
const withCommand = (
  plan: FilePlan,
  item: IntegrationItem | SetupItem,
): string => {
  const said = skipText(item);
  const command = plan.steps.find(
    (step) => step.executor === item.executor,
  )?.command;
  return command === undefined || said.includes(command)
    ? said
    : `${said}; run '${command}'`;
};

const itemText = (item: SetupItem): string => {
  if (item.reason !== undefined)
    return `  ${item.executor}: skipped, ${skipText(item)}\n`;
  const { connection, endpoint, executable, executor } = item;
  const account =
    connection?.action === "create"
      ? `create account ${connection.name} (system default, ${String(connection.maxConcurrentSessions)} Sessions)`
      : `use account ${connection?.name ?? ""} (${String(connection?.maxConcurrentSessions ?? "")} Sessions)`;
  const approval =
    executable?.action === "approve"
      ? `approve ${executable.path}`
      : "executable already approved";
  const through = endpoint === undefined ? "" : `, through ${endpoint.host}`;
  return `  ${executor} ${executable?.version ?? ""}: ${account}; ${approval}${through}\n`;
};

const integrationItemText = (item: IntegrationItem): string => {
  if (item.executable === undefined)
    return `  ${item.executor}: skipped, ${skipText(item)}\n`;
  return `  ${item.executor}: ${item.executable.action === "approve" ? `approve ${item.executable.path}` : "executable already approved"}\n`;
};

const hasWork = (preview: SetupPlan): boolean =>
  preview.plan.steps.some((step) => step.state === "change");

const previewText = (preview: SetupPlan): string =>
  `Maia uses the installed CLIs as they are, with your own login and config:\n${preview.items.map(itemText).join("")}${(preview.integrations ?? []).map(integrationItemText).join("")}${(preview.notes ?? []).map((note) => `  note: ${note}\n`).join("")}${planText(preview.plan)}`;

/**
 * Writes the result. When the file lists a CLI that waits for a person, the
 * result still prints, beside `ok: false` and the failure, and the exit code
 * is that failure's.
 */
const finish = (
  context: CommandContext,
  shown: {
    readonly output: { readonly command: string; readonly result: unknown };
    readonly text: string;
  },
  plan?: FilePlan,
): number => {
  const error = plan === undefined ? undefined : personError(plan);
  if (error === undefined) {
    write(context, shown.output, shown.text);
    return 0;
  }
  writeSuccess(
    shown.output,
    { ...context, error, ok: false },
    () => shown.text,
  );
  if (!context.json) context.io.stderr(`maia: ${error.message}\n`);
  return exitCodeOf(error);
};

/**
 * `--max-sessions` sizes an account setup creates. An existing account keeps
 * its cap, which `connection capacity set` changes, so say so.
 */
const withCapacityNotes = (
  plan: ConnectionSystemPreviewResult,
  requested: number | undefined,
): ConnectionSystemPreviewResult & { readonly notes?: readonly string[] } => {
  const notes = plan.items.flatMap(({ connection, reason }) =>
    requested === undefined ||
    reason !== undefined ||
    connection?.action !== "existing" ||
    connection.maxConcurrentSessions === requested
      ? []
      : [
          `existing account ${connection.name} keeps Sessions<=${String(connection.maxConcurrentSessions)}, not ${String(requested)}; use 'maia connection capacity set ${connection.name} --max-sessions ${String(requested)} --expected-revision <revision>' to change it.`,
        ],
  );
  return notes.length === 0 ? plan : { ...plan, notes };
};

/** What the accounts and the Project steps did; `plan` names the Project. */
type Applied = {
  readonly project?: ProjectApplied;
  readonly result: ConnectionSystemConfirmResult;
};

const confirmedText = ({ project, result }: Applied, plan?: FilePlan): string =>
  `${result.items
    .map(
      (item) =>
        `${item.executor}: account ${item.connection.name} (${item.connection.connectionId})${item.connectionReceipt === undefined ? "" : ", created"}${item.approvalReceipt === undefined ? "" : ", executable approved"}\n`,
    )
    .join("")}${(result.integrations ?? [])
    .map(
      (item) =>
        `${item.executor}: executable ${item.approvalReceipt === undefined ? "already approved" : "approved"}\n`,
    )
    .join(
      "",
    )}${project === undefined || plan === undefined ? "" : projectAppliedText(plan, project)}` ||
  "Nothing changed.\n";

const readSetup = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--config", "--max-sessions"]),
    new Set(["--no-project", "--non-interactive", ...TWO_PHASE_FLAGS]),
  );
  requirePositionals(parsed.positionals, 0);
  const sessions = parsed.options.get("--max-sessions");
  if (
    sessions !== undefined &&
    !/^(?:[1-9]|[1-5][0-9]|6[0-4])$/u.test(sessions)
  )
    throw new CliArgumentError("--max-sessions must be 1 to 64.");
  const config = parsed.options.get("--config");
  if (config !== undefined && sessions !== undefined)
    throw new CliArgumentError(
      "Use one of '--config' or '--max-sessions': the file declares the cap.",
    );
  return {
    commandId: parsed.options.get("--command-id"),
    config,
    maxConcurrentSessions:
      sessions === undefined ? undefined : Number(sessions),
    /** `--no-project`: register no Project and grant none, even inside a Git repository. */
    noProject: parsed.flags.has("--no-project"),
    requested: requestedTwoPhaseMode(parsed.flags),
    /** `--non-interactive`: no person answers, whatever the terminal is. */
    unattended: parsed.flags.has("--non-interactive"),
  };
};

/**
 * The confirmation binds the preview's digest and proof, and the cap it
 * previewed. With a plan, a refusal names the command that runs the rest.
 */
const confirm = (context: CommandContext, preview: object, plan?: FilePlan) =>
  Effect.gen(function* () {
    const parameters = yield* confirmParameters(
      connectionSystemConfirmParametersSchema,
      preview,
      ["integrations", "items", "notes", "plan"],
    );
    const hint =
      plan === undefined
        ? undefined
        : `Steps already done stay done; run '${plan.resume}' for the rest.`;
    yield* recheckProject(context, plan);
    const result = yield* required(
      context.dependencies.confirmSystemConnections?.(parameters),
      hint,
    );
    const project =
      plan === undefined || hint === undefined
        ? undefined
        : yield* applyProject({ confirmed: result, context, hint }, plan);
    return { ...(project === undefined ? {} : { project }), result };
  });

/**
 * The Node's preview, with the cap of the file or of `--max-sessions`, and
 * the plan over it and the working directory's Project.
 */
const preview = (
  context: CommandContext,
  input: ReturnType<typeof readSetup>,
  file: SetupFile | undefined,
) => {
  const sessions = file?.maxSessions ?? input.maxConcurrentSessions;
  return Effect.gen(function* () {
    const commandId = yield* commandIdentifier(input.commandId);
    const plan = yield* required(
      context.dependencies.previewSystemConnections?.({
        commandId,
        // A setup file names vendor CLIs alone, so a run from one approves no pi.
        ...(file === undefined ? { includeIntegrations: true } : {}),
        ...(sessions === undefined ? {} : { maxConcurrentSessions: sessions }),
      }),
    );
    const project: SetupProject = yield* readProject(context, {
      noProject: input.noProject,
      usable: plan.items.some((item) => item.connection !== undefined),
    });
    return {
      ...withCapacityNotes(plan, sessions),
      plan: planSetup(
        { ...(file === undefined ? {} : { file }), project },
        plan,
        skipText,
      ),
    };
  });
};

/**
 * A plan with nothing to confirm: done when a CLI is in use, otherwise a
 * `resource_not_found` failure (exit 66) whose message lists why setup
 * skipped each CLI, so the exit code and `ok` always agree.
 */
const settled = (context: CommandContext, plan: SetupPlan): number => {
  if (
    plan.plan.file !== undefined ||
    [...plan.items, ...(plan.integrations ?? [])].some(
      (item) => item.reason === undefined,
    )
  ) {
    const waits = personError(plan.plan) !== undefined;
    return finish(
      context,
      {
        output: { command: "setup", result: { preview: markPreview(plan) } },
        text: `${previewText(plan)}${waits ? "" : "Already set up.\n"}`,
      },
      plan.plan,
    );
  }
  if (!context.json) context.io.stdout(previewText(plan));
  const reasons = [...plan.items, ...(plan.integrations ?? [])]
    .map((item) => `${item.executor} ${withCommand(plan.plan, item)}`)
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

/** `preview`: the one this run made; `carried`: the plan of one piped back. */
const writeConfirmed = (
  context: CommandContext,
  applied: Applied,
  { carried, preview: plan }: { carried?: FilePlan; preview?: SetupPlan } = {},
): number => {
  const steps = plan?.plan ?? carried;
  return finish(
    context,
    {
      output: {
        command: "setup",
        result: {
          ...(plan === undefined ? {} : { preview: markPreview(plan) }),
          ...applied,
        },
      },
      text: confirmedText(applied, steps),
    },
    steps,
  );
};

const writeDryRun = (context: CommandContext, plan: SetupPlan): number => {
  const config = plan.plan.file === undefined ? "" : " --config <path>";
  write(
    context,
    { command: "connection.system.preview", result: markPreview(plan) },
    hasWork(plan)
      ? `${previewText(plan)}Confirm with: maia --json setup${config} --dry-run | maia setup${config} --confirm-stdin\n`
      : `${previewText(plan)}Nothing to confirm.\n`,
  );
  return 0;
};

/** Confirms a preview piped back, once its plan matches its digest, the file and `--no-project`. */
const confirmPiped = (
  context: CommandContext,
  choices: Parameters<typeof pipedPlan>[1],
) =>
  Effect.gen(function* () {
    const piped = yield* readPipedPreview(context);
    const carried = yield* pipedPlan(piped, choices);
    if (
      carried !== undefined &&
      !carried.steps.some((step) => step.state === "change") &&
      personError(carried) === undefined
    )
      return reportError(
        {
          code: "resource_not_found",
          message: "The piped preview has nothing to confirm.",
          retryable: false,
        },
        context,
      );
    const applied = yield* confirm(context, piped, carried);
    return writeConfirmed(context, applied, { carried });
  });

/** Confirms a preview this run made: `--yes` did, or a person answers. */
const confirmFresh = (
  context: CommandContext,
  plan: SetupPlan,
  mode: "prompt" | "yes",
) =>
  Effect.gen(function* () {
    if (!context.json) context.io.stdout(previewText(plan));
    if (mode === "prompt" && !(yield* askToConfirm(context, "Use them?"))) {
      context.io.stderr("Cancelled; nothing changed.\n");
      return EXIT_CANCELLED;
    }
    const applied = yield* confirm(context, plan, plan.plan);
    return writeConfirmed(context, applied, { preview: plan });
  });

/**
 * `maia setup`: the Node previews what Maia will use, a person confirms (or
 * `--yes`), then the Node sets it up. Inside a Git repository the plan also
 * registers its root as a Project and grants that Project each account setup
 * uses; `--no-project` leaves it out. `--dry-run` prints the preview and
 * `--confirm-stdin` confirms one piped back. `--config` takes the choices
 * from a file; `--non-interactive` never asks.
 */
export const runSetup = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readSetup(tokens);
    const { config, noProject, requested, unattended } = input;
    const file =
      config === undefined ? undefined : yield* readSetupFile(config);
    if (requested === "confirm-stdin")
      return yield* confirmPiped(context, {
        ...(file === undefined ? {} : { file }),
        noProject,
      });
    const plan = yield* preview(context, input, file);
    if (requested === "dry-run") return writeDryRun(context, plan);
    if (!hasWork(plan)) return settled(context, plan);
    const asks = unattended
      ? { ...context, io: { ...context.io, interactive: false } }
      : context;
    return yield* confirmFresh(
      context,
      plan,
      requested ?? promptOrRefuse(asks),
    );
  }).pipe(Effect.catch(reportSetupFailure(context)));

const readPolicyChange = (parsed: ParsedOptions) => {
  const [executor, policy] = parsed.positionals;
  if (executor !== EXECUTOR_IDS.claudeCode && executor !== EXECUTOR_IDS.codex)
    throw new CliArgumentError("The CLI must be claude-code or codex-cli.");
  if (policy !== "auto" && policy !== "off" && policy !== "notify")
    throw new CliArgumentError(
      "The update policy must be auto, notify or off.",
    );
  return { executor, policy } as const;
};

const POLICY_EFFECT = {
  auto: "Maia updates a CLI npm installed for this user to each release at least 7 days old, and approves it.",
  notify: "Maia proposes updates in 'maia connection detect'.",
  off: "Maia stops proposing updates; detection still shows the facts.",
} as const;

const policyText = (plan: ConnectionUpkeepPreviewResult): string =>
  `${plan.executor}: update policy ${plan.current} -> ${plan.policy}. ${POLICY_EFFECT[plan.policy]}\n`;

const policyConfirmedText = (result: ConnectionUpkeepConfirmResult): string =>
  `${result.executor}: update policy ${result.policy} (receipt ${result.receipt.receiptId})\n`;

/** The confirmation takes the preview's proof and digest, not the revisions it saw. */
const confirmPolicy = (context: CommandContext, preview: object) =>
  Effect.gen(function* () {
    const parameters = yield* confirmParameters(
      connectionUpkeepConfirmParametersSchema,
      preview,
      ["authorizationRevision", "current", "policyRevision"],
    );
    return yield* required(
      context.dependencies.confirmConnectionUpkeep?.(parameters),
    );
  });

const previewPolicy = (
  context: CommandContext,
  parsed: ParsedOptions,
  change: ReturnType<typeof readPolicyChange>,
) =>
  Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      required(
        context.dependencies.previewConnectionUpkeep?.({
          commandId,
          ...change,
        }),
      ),
  );

const writePolicySet = (
  context: CommandContext,
  result: ConnectionUpkeepConfirmResult,
  plan?: ConnectionUpkeepPreviewResult,
): number => {
  write(
    context,
    {
      command: "connection.update-policy.set",
      result: { ...(plan === undefined ? {} : { preview: plan }), result },
    },
    policyConfirmedText(result),
  );
  return 0;
};

/** The same policy again changes nothing, so it writes no receipt. */
const writePolicyUnchanged = (
  context: CommandContext,
  plan: ConnectionUpkeepPreviewResult,
): number => {
  write(
    context,
    { command: "connection.update-policy.set", result: { preview: plan } },
    `${plan.executor}: update policy is already ${plan.policy}; nothing changed.\n`,
  );
  return 0;
};

const writePolicyDryRun = (
  context: CommandContext,
  plan: ConnectionUpkeepPreviewResult,
): number => {
  write(
    context,
    { command: "connection.upkeep.preview", result: plan },
    `${policyText(plan)}Confirm with: maia --json connection update-policy set ${plan.executor} ${plan.policy} --dry-run | maia connection update-policy set --confirm-stdin\n`,
  );
  return 0;
};

const readPolicyRequest = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(TWO_PHASE_FLAGS),
  );
  const requested = requestedTwoPhaseMode(parsed.flags);
  requirePositionals(parsed.positionals, requested === "confirm-stdin" ? 0 : 2);
  return { parsed, requested };
};

/** Shows the plan text and asks a person, unless `--yes` already did; false on no. */
const approvedByPerson = (
  context: CommandContext,
  requested: ReturnType<typeof requestedTwoPhaseMode>,
  [text, question]: readonly [string, string],
) =>
  Effect.gen(function* () {
    const mode = requested ?? promptOrRefuse(context);
    if (!context.json) context.io.stdout(text);
    if (mode !== "prompt" || (yield* askToConfirm(context, question)))
      return true;
    context.io.stderr("Cancelled; nothing changed.\n");
    return false;
  });

/**
 * `maia connection update-policy set <claude-code|codex-cli> <off|notify>`:
 * the Node previews the change, a person confirms (or `--yes`), then the Node
 * records it with a receipt. `--dry-run` prints the preview and
 * `--confirm-stdin` confirms one piped back.
 */
export const runConnectionUpdatePolicySet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { parsed, requested } = readPolicyRequest(tokens);
    if (requested === "confirm-stdin")
      return writePolicySet(
        context,
        yield* confirmPolicy(context, yield* readPipedPreview(context)),
      );
    const plan = yield* previewPolicy(
      context,
      parsed,
      readPolicyChange(parsed),
    );
    if (requested === "dry-run") return writePolicyDryRun(context, plan);
    if (plan.current === plan.policy)
      return writePolicyUnchanged(context, plan);
    if (
      !(yield* approvedByPerson(context, requested, [
        policyText(plan),
        "Change it?",
      ]))
    )
      return EXIT_CANCELLED;
    return writePolicySet(context, yield* confirmPolicy(context, plan), plan);
  }).pipe(Effect.catch(reportSetupFailure(context)));

export const reportSetupFailure =
  (context: CommandContext) => (error: unknown) =>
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
        error instanceof SetupNodeError && error.hint !== undefined
          ? { ...context, hint: error.hint }
          : context,
      ),
    );

type Kind = "install" | "update";
type Preview = HarnessInstallPreviewResult | HarnessUpdatePreviewResult;
type Ready = Extract<Preview, { readonly state: "ready" }>;
type Blocked = Extract<Preview, { readonly state: "blocked" }>;
type Confirmed = HarnessInstallConfirmResult | HarnessUpdateConfirmResult;

/** Why there is nothing to confirm; true when nothing needed doing. */
const BLOCKED: Record<HarnessChangeBlockedReason, readonly [string, boolean]> =
  {
    ["already-installed"]: ["is already installed; nothing changed.", true],
    ["installed-another-way"]: [
      "was installed another way; update it the same way.",
      false,
    ],
    ["no-eligible-version"]: [
      "has no newer release that is at least 7 days old; nothing changed.",
      true,
    ],
    ["not-installed"]: [
      "is not installed; install it with 'maia connection install'.",
      false,
    ],
    ["not-on-node-path"]: [
      "cannot be installed: the Node's PATH holds no per-user bin folder (~/.local/bin or ~/.npm-global/bin).",
      false,
    ],
    ["npm-missing"]: ["cannot be installed: the Node finds no npm.", false],
  };

const changePlanText = ({ executor, plan }: Ready): string =>
  [
    `${executor}: ${plan.from === undefined ? "install" : `update ${plan.from} ->`} ${plan.version}, released ${plan.publishedAt.slice(0, 10)}, into ${plan.prefix}`,
    `  ${plan.command}`,
    "  No admin rights; Maia then approves the new binary.",
    "",
  ].join("\n");

const writeBlocked = (context: CommandContext, preview: Blocked): number => {
  const [text, done] = BLOCKED[preview.reason];
  const hint = preview.hint === undefined ? "" : `  ${preview.hint}\n`;
  write(
    context,
    { command: preview.method, result: preview },
    `${preview.executor} ${text}\n${hint}`,
  );
  return done ? 0 : EXIT_CANCELLED;
};

const writeChangeConfirmed = (
  context: CommandContext,
  result: Confirmed,
  preview?: Ready,
): number => {
  write(
    context,
    {
      command: result.method,
      result: { ...(preview === undefined ? {} : { preview }), result },
    },
    `${result.executor}: ${result.installed.version} at ${result.installed.binary}, approved (receipt ${result.receipt.receiptId})\n`,
  );
  return 0;
};

const writeChangeDryRun = (
  context: CommandContext,
  kind: Kind,
  preview: Ready,
): number => {
  write(
    context,
    { command: preview.method, result: preview },
    `${changePlanText(preview)}Confirm with: maia --json connection ${kind} ${preview.executor} --dry-run | maia connection ${kind} --confirm-stdin\n`,
  );
  return 0;
};

const readExecutor = (parsed: ParsedOptions): ConnectionExecutor => {
  const [executor] = parsed.positionals;
  if (executor !== EXECUTOR_IDS.claudeCode && executor !== EXECUTOR_IDS.codex)
    throw new CliArgumentError("The CLI must be claude-code or codex-cli.");
  return executor;
};

const previewChange = (
  context: CommandContext,
  kind: Kind,
  parsed: ParsedOptions,
) =>
  Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => {
      const parameters = { commandId, executor: readExecutor(parsed) };
      const { previewHarnessInstall, previewHarnessUpdate } =
        context.dependencies;
      return required<Preview>(
        kind === "install"
          ? previewHarnessInstall?.(parameters)
          : previewHarnessUpdate?.(parameters),
      );
    },
  );

/** The confirmation takes the preview's proof and digest, not its plan. */
const confirmChange = (context: CommandContext, kind: Kind, piped: object) => {
  const { confirmHarnessInstall, confirmHarnessUpdate } = context.dependencies;
  return kind === "install"
    ? Effect.flatMap(
        confirmParameters(harnessInstallConfirmParametersSchema, piped, [
          "plan",
          "state",
        ]),
        (parameters) =>
          required<Confirmed>(confirmHarnessInstall?.(parameters)),
      )
    : Effect.flatMap(
        confirmParameters(harnessUpdateConfirmParametersSchema, piped, [
          "plan",
          "state",
        ]),
        (parameters) => required<Confirmed>(confirmHarnessUpdate?.(parameters)),
      );
};

const readRequest = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(TWO_PHASE_FLAGS),
  );
  const requested = requestedTwoPhaseMode(parsed.flags);
  requirePositionals(parsed.positionals, requested === "confirm-stdin" ? 0 : 1);
  return { parsed, requested };
};

/**
 * `maia connection install|update <claude-code|codex-cli>`: the Node plans
 * the vendor's npm package at the newest release at least 7 days old, a
 * person confirms (or `--yes`), then the Node installs it for this user,
 * approves the new binary and records one receipt. `--dry-run` prints the
 * plan and `--confirm-stdin` confirms one piped back.
 */
const runChange =
  (kind: Kind) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.gen(function* () {
      const { parsed, requested } = readRequest(tokens);
      if (requested === "confirm-stdin")
        return writeChangeConfirmed(
          context,
          yield* confirmChange(context, kind, yield* readPipedPreview(context)),
        );
      const plan = yield* previewChange(context, kind, parsed);
      if (plan.state === "blocked") return writeBlocked(context, plan);
      if (requested === "dry-run")
        return writeChangeDryRun(context, kind, plan);
      if (
        !(yield* approvedByPerson(context, requested, [
          changePlanText(plan),
          "Go ahead?",
        ]))
      )
        return EXIT_CANCELLED;
      return writeChangeConfirmed(
        context,
        yield* confirmChange(context, kind, plan),
        plan,
      );
    }).pipe(Effect.catch(reportSetupFailure(context)));

export const runConnectionInstall = runChange("install");
export const runConnectionUpdate = runChange("update");
