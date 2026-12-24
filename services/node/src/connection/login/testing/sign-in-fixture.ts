import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Deferred, Effect, Exit, Redacted } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ConnectionRequest } from "../../records/index.js";
import {
  makeServices,
  type NodeServices,
  run,
  type Services,
} from "../../testing/application-fixture.js";
import type { ConnectionUsageService } from "../../usage/index.js";

export const PASTED_CODE = "pasted-one-time-code_0123456789";

type SignInSeen = {
  readonly codes: string[];
  readonly ended: string[];
  readonly flows: string[];
  /** Each vendor call, marked with whether it ran inside the account's sign-in lock. */
  readonly locked: string[];
};

/** A CLI that holds the code until the test lets it answer. */
export type SignInGate = {
  readonly entered: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
};

const waitAt = (gate: SignInGate | undefined) =>
  gate === undefined
    ? Effect.void
    : Deferred.done(gate.entered, Exit.void).pipe(
        Effect.andThen(Deferred.await(gate.release)),
      );

const completeDouble =
  (
    finishes: boolean,
    seen: SignInSeen,
    gate?: SignInGate,
  ): ConnectionUsageService["completeLogin"] =>
  (_connection, loginId, authorizationCode) =>
    Effect.suspend(() => {
      seen.locked.push("complete");
      seen.codes.push(`${loginId}:${Redacted.value(authorizationCode)}`);
      return finishes
        ? waitAt(gate)
        : Effect.fail(
            makeNodeRuntimeError(
              "configuration_invalid",
              "Claude Code could not finish sign-in. Start sign-in again.",
            ),
          );
    });

const startDouble =
  (seen: SignInSeen): ConnectionUsageService["startLogin"] =>
  (_connection, flow) =>
    Effect.sync(() => {
      seen.locked.push("start");
      seen.flows.push(flow);
      return {
        authUrl: "https://claude.com/cai/oauth/authorize?code=true",
        expiresAt: "1970-01-01T00:15:00.000Z",
        loginId: "login_01",
      };
    });

const lockDouble =
  (seen: SignInSeen): ConnectionUsageService["withLoginLock"] =>
  (connectionId, effect) =>
    Effect.sync(() => {
      seen.locked.push(`enter:${connectionId}`);
    }).pipe(
      Effect.andThen(effect),
      Effect.ensuring(
        Effect.sync(() => {
          seen.locked.push(`leave:${connectionId}`);
        }),
      ),
    );

/** A vendor sign-in double: Claude's link on start, and the CLI's verdict on the code. */
const signInDouble = (
  finishes: boolean,
  seen: SignInSeen,
  gate?: SignInGate,
): ConnectionUsageService => ({
  completeLogin: completeDouble(finishes, seen, gate),
  endLogin: (_connection, loginId) =>
    Effect.sync(() => {
      seen.ended.push(loginId);
    }),
  listModels: () => Effect.die("A sign-in lists no models."),
  refresh: () => Effect.die("A sign-in reads no usage."),
  startLogin: startDouble(seen),
  withLoginLock: lockDouble(seen),
});

export const signInServices = async (finishes = true, gate?: SignInGate) => {
  const seen: SignInSeen = { codes: [], ended: [], flows: [], locked: [] };
  const services = {
    ...(await makeServices()),
    connectionUsage: signInDouble(finishes, seen, gate),
  };
  await run(services, {
    method: "connection.create",
    parameters: {
      commandId: "command_claude",
      configRootKind: "maia-managed",
      executor: EXECUTOR_IDS.claudeCode,
      name: "claude-1",
    },
  });
  return { seen, services };
};

export const startPasted = (
  services: NodeServices,
  commandId = "command_start",
) =>
  run(services, {
    method: "connection.login.start",
    parameters: {
      commandId,
      connectionId: "connection_1",
      expectedRevision: "1",
      flow: "pasted-code",
    },
  });

export const completeRequest = (
  parameters: {
    readonly authorizationCode?: string;
    readonly expectedRevision?: string;
  } = {},
): ConnectionRequest => ({
  method: "connection.login.complete",
  parameters: {
    authorizationCode: parameters.authorizationCode ?? PASTED_CODE,
    commandId: "command_complete",
    connectionId: "connection_1",
    expectedRevision: parameters.expectedRevision ?? "2",
    loginId: "login_01",
  },
});

export const completeWith = (
  services: NodeServices,
  parameters: Parameters<typeof completeRequest>[0] = {},
) => run(services, completeRequest(parameters));

export const commandRow = (database: Services["sqlite"], commandId: string) =>
  database
    .prepare("SELECT * FROM command_receipts WHERE command_id = ?")
    .get(commandId);
