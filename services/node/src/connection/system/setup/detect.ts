import {
  type ConnectionDetectParameters,
  type ConnectionDetectResult,
  type ConnectionExecutor,
  type DetectedExecutor,
  EXECUTOR_IDS,
  integrationStatusClaudeCodeResultSchema,
  integrationStatusCodexResultSchema,
  integrationStatusPiResultSchema,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { SystemSetupState } from "../../index.js";
import type { Availability } from "../availability/index.js";
import { upkeepOf } from "../availability/index.js";
import type { DetectOptions } from "../vendor-cli/index.js";

import {
  type Approval,
  type ApprovedExecutor,
  type Detected,
  type DetectedPi,
  parsed,
  type SystemSetupServices,
} from "./services.js";

type StatusItem = {
  readonly authorization?: { readonly executableSha256: string };
  readonly authorizationAvailable: boolean;
  readonly nextAction: string;
};

/** The SHA-256 of the executable an active authorization approves, if one is active. */
const activeSha256 = (status: {
  readonly items: readonly [StatusItem];
}): string | undefined => {
  const [item] = status.items;
  return item.nextAction === "none"
    ? item.authorization?.executableSha256
    : undefined;
};

/** The integration status request of an executor, as `maia integration status <executor>` sends it. */
const statusRequest = (executor: ApprovedExecutor) => {
  if (executor === EXECUTOR_IDS.pi)
    return {
      method: "integration.status.pi",
      parameters: { integration: EXECUTOR_IDS.pi },
    } as const;
  return executor === EXECUTOR_IDS.codex
    ? ({
        method: "integration.status.codex",
        parameters: { integration: "codex" },
      } as const)
    : ({
        method: "integration.status.claude-code",
        parameters: { integration: EXECUTOR_IDS.claudeCode },
      } as const);
};

/** The active authorization's executable digest, read through the executor's status schema. */
const activeOf = (executor: ApprovedExecutor, value: unknown) => {
  if (executor === EXECUTOR_IDS.pi)
    return Effect.map(
      parsed(integrationStatusPiResultSchema, value),
      activeSha256,
    );
  return executor === EXECUTOR_IDS.codex
    ? Effect.map(
        parsed(integrationStatusCodexResultSchema, value),
        activeSha256,
      )
    : Effect.map(
        parsed(integrationStatusClaudeCodeResultSchema, value),
        activeSha256,
      );
};

const statusOf = (
  services: SystemSetupServices,
  executor: ApprovedExecutor,
): Effect.Effect<string | undefined, NodeRuntimeError> =>
  services
    .integration(statusRequest(executor), "connection-detect")
    .pipe(Effect.flatMap((value) => activeOf(executor, value)));

/**
 * Approved when the active authorization approves this exact binary: a
 * CLI that updated itself since needs approval again. A Node that cannot
 * approve vendor executables (its platform, or a failing status) reports
 * `unavailable`.
 */
const approvalOf = (
  services: SystemSetupServices,
  executor: ApprovedExecutor,
  binary: DetectedExecutor["binary"],
): Effect.Effect<Approval> =>
  statusOf(services, executor).pipe(
    Effect.flatMap((approved) =>
      approved === undefined || !binary.found
        ? Effect.succeed<Approval>("approve")
        : Effect.map(services.vendorCli.sha256(binary.path), (current) =>
            Option.contains(current, approved) ? "approved" : "approve",
          ),
    ),
    Effect.orElseSucceed((): Approval => "unavailable"),
  );

const systemConnection = (state: SystemSetupState) =>
  state.existing === undefined
    ? {}
    : {
        connection: {
          connectionId: state.existing.connectionId,
          name: state.existing.name,
          state: state.existing.state,
        },
      };

const detectOne = (
  services: SystemSetupServices,
  executor: ConnectionExecutor,
  options: DetectOptions,
) =>
  Effect.all({
    probe: services.vendorCli.detect(executor, options),
    state: services.database.systemSetup.state(executor),
  }).pipe(
    Effect.flatMap(({ probe, state }) =>
      Effect.map(
        approvalOf(services, executor, probe.binary),
        (approval): Detected => ({
          approval,
          item: {
            ...probe,
            ...systemConnection(state),
            executableApproved: approval === "approved",
            executor,
          },
          state,
        }),
      ),
    ),
  );

export const detectBoth = (
  services: SystemSetupServices,
  options: DetectOptions,
) =>
  Effect.all(
    [
      detectOne(services, EXECUTOR_IDS.claudeCode, options),
      detectOne(services, EXECUTOR_IDS.codex, options),
    ],
    { concurrency: 2 },
  );

/** pi and whether its approval holds; it signs in through a gateway Connection, so setup reads no sign-in. */
export const detectPi = (services: SystemSetupServices) =>
  Effect.flatMap(services.vendorCli.locatePi(), (binary) =>
    Effect.map(
      approvalOf(services, EXECUTOR_IDS.pi, binary),
      (approval): DetectedPi => ({
        approval,
        item: {
          binary,
          executableApproved: approval === "approved",
          executor: EXECUTOR_IDS.pi,
        },
      }),
    ),
  );

/** The item plus its upkeep facts, once the CLI exists. */
const withUpkeep = (
  services: SystemSetupServices,
  available: Availability,
  { approval, item }: Detected,
): Effect.Effect<DetectedExecutor, NodeRuntimeError> =>
  Effect.map(services.database.upkeep.state(item.executor), (state) => {
    const upkeep = upkeepOf({
      approval,
      available,
      binary: item.binary,
      executor: item.executor,
      ...(state === undefined ? {} : { state }),
    });
    return upkeep === undefined ? item : { ...item, upkeep };
  });

/** The maia a Session runs, when the request asks for it. */
const sessionCliOf = (
  services: SystemSetupServices,
  parameters: ConnectionDetectParameters,
) =>
  parameters.sessionCli === true
    ? Effect.map(services.vendorCli.sessionCli(), (sessionCli) => ({
        sessionCli,
      }))
    : Effect.succeed({});

/** The maia a Session runs and the integration executors, each when the request asks for it. */
const askedOf = (
  services: SystemSetupServices,
  parameters: ConnectionDetectParameters,
) =>
  Effect.all(
    [
      sessionCliOf(services, parameters),
      parameters.includeIntegrations === true
        ? Effect.map(detectPi(services), (pi) => ({
            integrations: [pi.item] as const,
          }))
        : Effect.succeed({}),
    ],
    { concurrency: 2 },
  ).pipe(Effect.map(([cli, integrations]) => ({ ...cli, ...integrations })));

/** The upkeep facts ride along when the request asks, so an older client keeps decoding detection. */
export const detectSystemConnections = (
  services: SystemSetupServices,
  parameters: ConnectionDetectParameters = {},
): Effect.Effect<ConnectionDetectResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const [[claude, codex], asked] = yield* Effect.all(
      [detectBoth(services, {}), askedOf(services, parameters)],
      { concurrency: 2 },
    );
    if (parameters.upkeep !== true)
      return {
        executors: [claude.item, codex.item],
        method: "connection.detect",
        ...asked,
      };
    const available = yield* services.availability?.cached ??
      Effect.succeed<Availability>({});
    return {
      executors: [
        yield* withUpkeep(services, available, claude),
        yield* withUpkeep(services, available, codex),
      ],
      method: "connection.detect",
      ...asked,
    };
  });
