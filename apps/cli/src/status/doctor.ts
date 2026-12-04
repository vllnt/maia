import {
  type ConnectionDetectResult,
  type ConnectionListResult,
  type DetectedExecutor,
  EXECUTOR_IDS,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  type CliServices,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  requireNoArguments,
  writeSuccess,
} from "../command-line/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

/** One check that changes nothing; a failed one names the next command to run. */
export type DoctorCheck = {
  readonly code: string;
  readonly detail?: string;
  readonly next?: string;
  readonly ok: boolean;
};

/** Where a check ran: this machine, or the Node `--node` names (the local Node by default). */
export type DoctorScope = "machine" | "node";

export type CliDoctorResult = {
  readonly checks: readonly (DoctorCheck & { readonly scope: DoctorScope })[];
  readonly command: "doctor";
  /** The remote Node the `node` checks reached; absent for this machine's Node. */
  readonly node?: string;
  readonly ok: boolean;
  readonly version: string;
};

const EXIT_FAILED = 70;

/** The words `maia integration` and `maia login` use for an executor. */
const vendorWords = (
  executor: DetectedExecutor["executor"],
): { readonly integration: string; readonly login: string } =>
  executor === EXECUTOR_IDS.codex
    ? { integration: "codex", login: "codex" }
    : { integration: EXECUTOR_IDS.claudeCode, login: "claude" };

/** The Node's answer, or nothing when it failed: doctor reports, never throws. */
const answer = <TValue>(effect: CliNodeEffect<TValue> | undefined) =>
  effect === undefined
    ? Effect.undefined
    : Effect.map(
        Effect.orElseSucceed(effect, () => ({ ok: false as const })),
        (result) => (result.ok ? result.value : undefined),
      );

const hasAccount = (
  item: DetectedExecutor,
  connections: ConnectionListResult | undefined,
): boolean =>
  item.connection?.state === "enabled" ||
  (connections?.items ?? []).some(
    (connection) =>
      connection.executor === item.executor && connection.state === "enabled",
  );

/**
 * The Node's render of Codex's prompt with the worker keys (D-105): a Codex
 * that ignores them sends every worker its Skills list again.
 */
const workerPromptChecks = (
  item: DetectedExecutor,
  version: string | undefined,
): readonly DoctorCheck[] => {
  const code = `${item.executor}.worker-prompt`;
  switch (item.workerPrompt) {
    case undefined:
      return [];
    case "ok":
      return [{ code, ok: true }];
    case "inconclusive":
      return [{ code, detail: "probe inconclusive", ok: true }];
    case "failed":
      return [
        {
          code,
          detail: `skills.* keys no longer honored by ${version === undefined ? "this Codex" : `Codex ${version}`}`,
          next: "update Maia",
          ok: false,
        },
      ];
  }
};

const vendorChecks = (
  item: DetectedExecutor,
  connections: ConnectionListResult | undefined,
): readonly DoctorCheck[] => {
  const { integration, login } = vendorWords(item.executor);
  if (!item.binary.found)
    return [{ code: item.executor, detail: "not installed", ok: true }];
  return [
    {
      code: `${item.executor}.account`,
      next: `maia setup, or maia login ${login}`,
      ok: hasAccount(item, connections),
    },
    {
      code: `${item.executor}.executable`,
      next: `maia integration plan ${integration}`,
      ok: item.executableApproved,
    },
    ...workerPromptChecks(item, item.binary.version),
  ].map((check) =>
    check.ok && check.detail === undefined
      ? { code: check.code, ok: true }
      : check,
  );
};

/** A failed `session-cli` check: why, in one sentence, and the fix. */
const sessionCliFailed = (detail: string, next: string): DoctorCheck => ({
  code: "session-cli",
  detail,
  next,
  ok: false,
});

/** The maia a Session runs as one check. */
const sessionCliCheck = (
  sessionCli: NonNullable<ConnectionDetectResult["sessionCli"]>,
): DoctorCheck => {
  switch (sessionCli.state) {
    case "missing":
      return sessionCliFailed(
        "Sessions find no maia on the Node's PATH",
        "install the Maia CLI on the Node's PATH, then restart the Node",
      );
    case "broken":
      return sessionCliFailed(
        `the maia Sessions run, ${sessionCli.path}, does not start`,
        `fix or remove ${sessionCli.path}, then restart the Node`,
      );
    case "mismatched":
      return sessionCliFailed(
        `the maia Sessions run, ${sessionCli.path}, ${sessionCli.version === undefined ? "names no version" : `is ${sessionCli.version}`} and this Node is ${sessionCli.nodeVersion}`,
        `put this Node's maia first on its PATH or remove ${sessionCli.path}, then restart the Node`,
      );
    case "ok":
      return { code: "session-cli", detail: sessionCli.path, ok: true };
  }
};

/** The maia a Session runs; a Node too old to report it adds no check. */
const sessionCliChecks = (
  sessionCli: ConnectionDetectResult["sessionCli"],
): readonly DoctorCheck[] =>
  sessionCli === undefined ? [] : [sessionCliCheck(sessionCli)];

const nodeChecks = (
  detected: ConnectionDetectResult | undefined,
  connections: ConnectionListResult | undefined,
): readonly DoctorCheck[] => {
  if (detected === undefined)
    return [{ code: "vendors", next: "maia connection detect", ok: false }];
  const checks = detected.executors.flatMap((item) =>
    vendorChecks(item, connections),
  );
  const usable = detected.executors.some(
    (item) =>
      item.binary.found &&
      item.executableApproved &&
      hasAccount(item, connections),
  );
  return [
    ...checks,
    ...sessionCliChecks(detected.sessionCli),
    ...(usable
      ? []
      : [
          {
            code: "worker",
            detail: "no Claude Code or Codex worker is ready",
            next: "install Claude Code or Codex, then maia setup",
            ok: false,
          },
        ]),
  ];
};

const formatDoctor = (result: CliDoctorResult): string =>
  `Maia doctor ${result.ok ? "ok" : "failed"}${result.node === undefined ? "" : ` (Node ${result.node})`}\n${result.checks
    .map(
      (check) =>
        `  ${check.code}${check.scope === "machine" ? " (this machine)" : ""}: ${check.ok ? "ok" : "failed"}${check.detail === undefined ? "" : ` (${check.detail})`}${check.ok || check.next === undefined ? "" : `; next: ${check.next}`}\n`,
    )
    .join("")}`;

/** The Node's lifecycle, or nothing when it does not answer. */
const readLifecycle = (
  dependencies: CommandContext["dependencies"],
): Effect.Effect<string | undefined, never, CliServices> =>
  Effect.map(
    Effect.option(
      Effect.map(
        Effect.suspend(() => dependencies.readStatus()),
        (node) => node.lifecycle,
      ),
    ),
    Option.getOrUndefined,
  );

const nodeCheck = (lifecycle: string | undefined): DoctorCheck =>
  lifecycle === undefined
    ? {
        code: "node",
        next: "maia-node",
        ok: false,
      }
    : { code: "node", detail: lifecycle, ok: true };

/** Every check; the vendor checks need a Node that answers. */
const readChecks = (
  context: CommandContext,
): Effect.Effect<readonly DoctorCheck[], never, CliServices> =>
  Effect.gen(function* () {
    const { dependencies, version } = context;
    const lifecycle = yield* readLifecycle(dependencies);
    const base: readonly DoctorCheck[] = [
      { code: "cli", detail: version, ok: true },
      nodeCheck(lifecycle),
    ];
    if (lifecycle === undefined) return base;
    const detected =
      (yield* answer(dependencies.detectConnections?.({ sessionCli: true }))) ??
      (yield* answer(dependencies.detectConnections?.({})));
    const connections = yield* answer(
      dependencies.listConnections?.({ limit: 100 }),
    );
    return [...base, ...nodeChecks(detected, connections)];
  });

/**
 * `maia doctor`: checks, changing nothing, of this CLI, the Node, the vendor CLIs,
 * their accounts and approved executables. Doctor calls no model.
 */
export const runDoctor = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requireNoArguments(tokens, "Doctor");
    const checks = yield* readChecks(context);
    const ok = checks.every((check) => check.ok);
    const result: CliDoctorResult = {
      checks: checks.map((check) => ({
        ...check,
        scope: check.code === "cli" ? "machine" : "node",
      })),
      command: "doctor",
      ...(context.node === undefined || context.node === LOCAL_NODE
        ? {}
        : { node: context.node }),
      ok,
      version: context.version,
    };
    writeSuccess(result, context, formatDoctor);
    return ok ? 0 : EXIT_FAILED;
  });
