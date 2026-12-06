import {
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  nodeApiEndpointSchema,
  type PairingRedeemResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient } from "../client/index.js";
import { MaiaClientError, type MaiaTransport } from "../request/index.js";

import { ANSWER_DEADLINE } from "./lifecycle.js";
import { bridgeClientError, shellBridgePolicy } from "./transport.js";

/**
 * The shell's pairing command, as the host's `invoke` offers it. The shell
 * sends `envelope` to the Node at `origin` with the one-time `code` as its
 * `Maia-Pairing` credential, keeps the credential the Node returns, and
 * answers the Node's response without it.
 */
export type ShellPairInvoke = (
  command: "shell_pair",
  parameters: {
    readonly code: string;
    readonly deadlineMs: number;
    readonly envelope: unknown;
    readonly origin: string;
  },
) => Promise<unknown>;

/** What a person gives to pair a shell, and the IDs of this redemption. */
export type ShellPairing = {
  readonly clientId: string;
  /** The one-time code `maia node pair` printed; 43 characters. */
  readonly code: string;
  readonly commandId: string;
  readonly messageId: string;
  /** The Node's exact origin: loopback, or a private-network reach origin. */
  readonly origin: string;
};

/** What a pairing reports to the page: everything but the credential, which the shell alone keeps. */
export type ShellPaired = Omit<PairingRedeemResult, "credential">;

/** The format a pairing code shares with the credential it redeems. */
const CODE = /^[A-Za-z0-9_-]{43}$/u;

const invalidRequest = (message: string) =>
  new MaiaClientError("invalid_request", message);

/** Refuses an origin the Node API would refuse and a code of the wrong form, before the shell sees them. */
const admit = (pairing: ShellPairing) =>
  Effect.gen(function* () {
    yield* Effect.try({
      catch: () =>
        invalidRequest(
          "The Node address must be an HTTP origin on loopback or a private IPv4 address.",
        ),
      try: () =>
        nodeApiEndpointSchema.parse({
          observationPath: NODE_API_OBSERVATION_PATH,
          operationPath: NODE_API_OPERATION_PATH,
          origin: pairing.origin,
          transport: "http-websocket",
        }),
    });
    if (!CODE.test(pairing.code))
      return yield* Effect.fail(
        invalidRequest("A pairing code has 43 letters, digits, - or _."),
      );
  });

/** The transport of the one redemption: its envelope goes to `shell_pair`. */
const pairingTransport = (
  invoke: ShellPairInvoke,
  pairing: ShellPairing,
): MaiaTransport => ({
  request: (envelope) =>
    Effect.runPromise(
      Effect.tryPromise({
        catch: bridgeClientError,
        try: () =>
          invoke("shell_pair", {
            code: pairing.code,
            deadlineMs: shellBridgePolicy.deadlineMs,
            envelope,
            origin: pairing.origin,
          }),
      }),
    ),
});

/** A shell that does not answer in time may have redeemed the code, so the outcome is unknown. */
const unanswered = () =>
  Effect.fail(
    new MaiaClientError(
      "outcome_unknown",
      "The shell did not answer the pairing in time.",
    ),
  );

/** The redemption as an Effect: checked, sent once, and reported without a credential. */
export const pairShellNodeEffect = (
  invoke: ShellPairInvoke,
  pairing: ShellPairing,
): Effect.Effect<ShellPaired, MaiaClientError> =>
  admit(pairing).pipe(
    Effect.andThen(
      Effect.tryPromise({
        catch: bridgeClientError,
        try: () =>
          createLocalNodeClient(
            pairingTransport(invoke, pairing),
          ).redeemPairing(
            { clientId: pairing.clientId, commandId: pairing.commandId },
            { messageId: pairing.messageId },
          ),
      }).pipe(
        Effect.timeoutOrElse({ duration: ANSWER_DEADLINE, orElse: unanswered }),
      ),
    ),
    Effect.map(({ credential: _credential, ...paired }) => paired),
  );

/**
 * Pairs the shell with a Node by a one-time code, through `shell_pair`. The
 * SDK builds and checks the `node.pairing.redeem` request and its answer;
 * the shell sends it with the code, keeps the credential, and never hands it
 * to the page. The SDK drops a credential a shell passes on anyway. An
 * origin or code of the wrong form rejects with `invalid_request` before the
 * shell sees it; a shell that does not answer within 6 seconds rejects with
 * `outcome_unknown`, since it may have redeemed the code.
 *
 * @param invoke - The host's command call.
 * @param pairing - The Node's origin, the code, and this redemption's IDs.
 * @returns The redemption, without its credential.
 * @example
 * const paired = await pairShellNode(invoke, { clientId, code, commandId, messageId, origin });
 */
export const pairShellNode = (
  invoke: ShellPairInvoke,
  pairing: ShellPairing,
): Promise<ShellPaired> =>
  Effect.runPromise(pairShellNodeEffect(invoke, pairing));

/** The shell's command that forgets its pairing, as the host's `invoke` offers it; it takes no parameter. */
export type ShellUnpairInvoke = (command: "shell_unpair") => Promise<unknown>;

/** Forgetting the pairing as an Effect: asked once, bounded like a boot command, and answered `null`. */
export const unpairShellNodeEffect = (
  invoke: ShellUnpairInvoke,
): Effect.Effect<void, MaiaClientError> =>
  Effect.tryPromise({
    catch: bridgeClientError,
    try: () => invoke("shell_unpair"),
  }).pipe(
    Effect.timeoutOrElse({
      duration: ANSWER_DEADLINE,
      orElse: () =>
        Effect.fail(
          new MaiaClientError(
            "outcome_unknown",
            "The shell did not answer whether it forgot the pairing.",
          ),
        ),
    }),
    Effect.flatMap((answer) =>
      answer === null
        ? Effect.void
        : Effect.fail(
            new MaiaClientError(
              "invalid_response",
              "The shell answered the unpairing with a value.",
              { cause: answer },
            ),
          ),
    ),
  );

/**
 * Asks a shell that reaches its Node by pairing to forget that pairing,
 * through `shell_unpair`: the shell deletes the credential it keeps, so its
 * next lifecycle read is `not_paired`. The Node keeps the pairing until a
 * person revokes it (`maia node pair revoke`), but no one holds its
 * credential any more. Call it where the shell reports `pairing`. It
 * resolves on the shell's `null` answer; any other answer rejects with
 * `invalid_response`, a shell without the command or one that denied the
 * page with `invalid_request`, and no answer within 6 seconds with
 * `outcome_unknown`, since the shell may have forgotten it.
 *
 * @param invoke - The host's command call.
 * @returns Nothing, once the shell forgot its pairing.
 * @example
 * await unpairShellNode(invoke);
 */
export const unpairShellNode = (invoke: ShellUnpairInvoke): Promise<void> =>
  Effect.runPromise(unpairShellNodeEffect(invoke));
