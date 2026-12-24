import {
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  nodeApiEndpointSchema,
  type PairingRedeemResult,
} from "@maiaos/protocol";
import { Duration, Effect, Schema } from "effect";

import { createLocalNodeClient } from "../client/index.js";
import { MaiaClientError, type MaiaTransport } from "../request/index.js";

import { ANSWER_DEADLINE } from "./lifecycle/index.js";
import {
  bridgeClientError,
  shellBridgePolicy,
  shellDeadlineMs,
} from "./transport/index.js";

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
  /** The Node's exact origin: loopback, a private-network reach origin or an HTTPS front. */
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
          "The Node address must be an HTTP origin on loopback or a private IPv4 address, or an HTTPS origin on a DNS name.",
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
            deadlineMs: shellDeadlineMs(envelope),
            envelope,
            origin: pairing.origin,
          }),
      }),
    ),
});

/** How long a redemption waits on the shell: its longest deadline, then its cancellation deadline, so a slow redeem never burns the one-time code. */
const REDEEM_DEADLINE = Duration.sum(
  Duration.millis(shellBridgePolicy.maximumDeadlineMs),
  Duration.fromInputUnsafe(shellBridgePolicy.cancellationDeadline),
);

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
        Effect.timeoutOrElse({ duration: REDEEM_DEADLINE, orElse: unanswered }),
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
 * shell sees it; a shell that does not answer within 31 seconds rejects with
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

/** One shell command, asked once and bounded like a boot command; no answer in time leaves the outcome unknown. */
const asked = (ask: () => Promise<unknown>, what: string) =>
  Effect.tryPromise({ catch: bridgeClientError, try: ask }).pipe(
    Effect.timeoutOrElse({
      duration: ANSWER_DEADLINE,
      orElse: () =>
        Effect.fail(
          new MaiaClientError(
            "outcome_unknown",
            `The shell did not answer ${what}.`,
          ),
        ),
    }),
  );

/** A command the shell answers `null` once it finishes. */
const answeredNull = (answer: unknown, what: string) =>
  answer === null
    ? Effect.void
    : Effect.fail(
        new MaiaClientError(
          "invalid_response",
          `The shell answered ${what} with a value.`,
          { cause: answer },
        ),
      );

/** The shell's command that forgets a pairing, as the host's `invoke` offers it: the active one without `nodeId`. */
export type ShellUnpairInvoke = (
  command: "shell_unpair",
  parameters?: { readonly nodeId: string },
) => Promise<unknown>;

/** Forgetting a pairing as an Effect: asked once, bounded like a boot command, and answered `null`. */
export const unpairShellNodeEffect = (
  invoke: ShellUnpairInvoke,
  nodeId?: string,
): Effect.Effect<void, MaiaClientError> =>
  asked(
    () =>
      nodeId === undefined
        ? invoke("shell_unpair")
        : invoke("shell_unpair", { nodeId }),
    "whether it forgot the pairing",
  ).pipe(Effect.flatMap((answer) => answeredNull(answer, "the unpairing")));

/**
 * Asks a shell that reaches its Nodes by pairing to forget one pairing,
 * through `shell_unpair`: the shell deletes the credential it keeps for
 * `nodeId`, or for the active Node without it, and the next Node it keeps
 * becomes active; with none left, its next lifecycle read is `not_paired`.
 * The Node keeps the pairing until a person revokes it (`maia node pair
 * revoke`), but no one holds its credential any more. Call it where the
 * shell reports `pairing`. It resolves on the shell's `null` answer; any
 * other answer rejects with `invalid_response`, a shell without the command
 * or one that denied the page with `invalid_request`, and no answer within
 * 6 seconds with `outcome_unknown`, since the shell may have forgotten it.
 *
 * @param invoke - The host's command call.
 * @param nodeId - The paired Node's ID from `listShellNodes`; the active Node when absent.
 * @returns Nothing, once the shell forgot the pairing.
 * @example
 * await unpairShellNode(invoke, nodeId);
 */
export const unpairShellNode = (
  invoke: ShellUnpairInvoke,
  nodeId?: string,
): Promise<void> => Effect.runPromise(unpairShellNodeEffect(invoke, nodeId));

const pairedNodeSchema = Schema.Struct({
  active: Schema.Boolean,
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u)),
  label: Schema.String.check(Schema.isBetweenLength(1, 256)),
});

/** A Node the shell paired with, as it lists it: an ID, a name to show and whether the shell opens on it. */
export type ShellPairedNode = typeof pairedNodeSchema.Type;

const decodePairedNodes = Schema.decodeUnknownSync(
  Schema.Array(pairedNodeSchema),
);

/** The shell's command that lists the Nodes it paired with; it takes no parameter. */
export type ShellNodesInvoke = (
  command: "shell_nodes_list",
) => Promise<unknown>;

/**
 * The Nodes a shell paired with, through `shell_nodes_list`: never an
 * origin or a credential, which the shell alone keeps. An answer of another
 * shape rejects with `invalid_response`, a shell without the command with
 * `invalid_request`, and no answer within 6 seconds with `outcome_unknown`.
 *
 * @param invoke - The host's command call.
 * @returns The paired Nodes, the active one marked.
 * @example
 * const nodes = await listShellNodes(invoke);
 */
export const listShellNodes = (
  invoke: ShellNodesInvoke,
): Promise<readonly ShellPairedNode[]> =>
  Effect.runPromise(
    asked(() => invoke("shell_nodes_list"), "the Node list").pipe(
      Effect.flatMap((answer) =>
        Effect.try({
          catch: (cause) =>
            new MaiaClientError(
              "invalid_response",
              "The shell's Node list could not be read.",
              { cause },
            ),
          try: () => decodePairedNodes(answer),
        }),
      ),
    ),
  );

/** The shell's command that makes a paired Node the active one. */
export type ShellNodeSelectInvoke = (
  command: "shell_node_select",
  parameters: { readonly nodeId: string },
) => Promise<unknown>;

/**
 * Makes a paired Node the shell's active one, through `shell_node_select`:
 * the shell opens on it next time and ends the streams of every other Node.
 * It resolves on the shell's `null` answer and rejects as `unpairShellNode`
 * does.
 *
 * @param invoke - The host's command call.
 * @param nodeId - The paired Node's ID from `listShellNodes`.
 * @returns Nothing, once that Node is active.
 * @example
 * await selectShellNode(invoke, nodeId);
 */
export const selectShellNode = (
  invoke: ShellNodeSelectInvoke,
  nodeId: string,
): Promise<void> =>
  Effect.runPromise(
    asked(() => invoke("shell_node_select", { nodeId }), "the Node pick").pipe(
      Effect.flatMap((answer) => answeredNull(answer, "the Node pick")),
    ),
  );
