import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  cliBuildCommit,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  writeSuccess,
} from "../command-line/index.js";
import {
  type CliNodeEffect,
  localNodeFoldersText,
} from "../local-node/index.js";

import {
  antigravityChecks,
  type DoctorCheck,
  nodeChecks,
} from "./checks/index.js";
import {
  readSmokeRequest,
  runSmoke,
  type SmokeRequest,
} from "./smoke/index.js";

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

/** The Node's answer, or nothing when it failed: doctor reports, never throws. */
const answer = <TValue>(effect: CliNodeEffect<TValue> | undefined) =>
  effect === undefined
    ? Effect.undefined
    : Effect.map(
        Effect.orElseSucceed(effect, () => ({ ok: false as const })),
        (result) => (result.ok ? result.value : undefined),
      );

const statusWord = (check: DoctorCheck): string => {
  if (!check.ok) return "failed";
  return check.state === "not-set-up" ? "not set up" : "ok";
};

const formatDoctor = (result: CliDoctorResult): string =>
  `Maia doctor ${result.ok ? "ok" : "failed"}${result.node === undefined ? "" : ` (Node ${result.node})`}\n${result.checks
    .map(
      (check) =>
        `  ${check.code}${check.scope === "machine" ? " (this machine)" : ""}: ${statusWord(check)}${check.detail === undefined ? "" : ` (${check.detail})`}${check.next === undefined || (check.ok && check.state === undefined) ? "" : `; next: ${check.next}`}\n`,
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

const readNodeChecks = (dependencies: CommandContext["dependencies"]) =>
  Effect.gen(function* () {
    const detected =
      (yield* answer(dependencies.detectConnections?.({ sessionCli: true }))) ??
      (yield* answer(dependencies.detectConnections?.({})));
    const connections = yield* answer(
      dependencies.listConnections?.({ limit: 100 }),
    );
    const agy = yield* answer(
      dependencies.statusAntigravityIntegration?.({
        integration: EXECUTOR_IDS.antigravity,
      }),
    );
    const now = yield* Clock.currentTimeMillis;
    return [
      ...nodeChecks(detected, connections, now),
      ...antigravityChecks(agy),
    ];
  });

/** Every check; the vendor checks, or the smoke when asked, need a Node that answers. */
const readChecks = (
  context: CommandContext,
  smoke: SmokeRequest | undefined,
): Effect.Effect<readonly DoctorCheck[], never, CliServices> =>
  Effect.gen(function* () {
    const { dependencies, version } = context;
    const lifecycle = yield* readLifecycle(dependencies);
    const commit = cliBuildCommit();
    const base: readonly DoctorCheck[] = [
      {
        code: "cli",
        detail:
          commit === undefined ? version : `${version} (commit ${commit})`,
        ok: true,
      },
      nodeCheck(lifecycle),
    ];
    if (lifecycle === undefined) return base;
    if (smoke !== undefined)
      return [...base, ...(yield* runSmoke(context, smoke))];
    return [...base, ...(yield* readNodeChecks(dependencies))];
  });

/**
 * `maia doctor`: checks, changing nothing, of this CLI, the Node, the vendor CLIs,
 * their accounts and approved executables. Doctor calls no model.
 * `maia doctor --smoke --project <id> --harness <executor-id>` instead starts a
 * throwaway Session there, waits for its first reply and archives it
 * (`runSmoke`): the one check that a Session starts and answers.
 */
export const runDoctor = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const smoke = readSmokeRequest(tokens);
    const checks = yield* readChecks(context, smoke);
    const ok = checks.every((check) => check.ok);
    const local = context.node === undefined || context.node === LOCAL_NODE;
    const result: CliDoctorResult = {
      checks: checks.map((check) => ({
        ...check,
        scope: check.code === "cli" ? "machine" : "node",
      })),
      command: "doctor",
      ...(local || context.node === undefined ? {} : { node: context.node }),
      ok,
      version: context.version,
    };
    const folders =
      context.json || !local
        ? ""
        : yield* localNodeFoldersText(context.profile);
    writeSuccess(
      result,
      { ...context, ok },
      (value) => `${formatDoctor(value)}${folders}`,
    );
    return ok ? 0 : EXIT_FAILED;
  });
