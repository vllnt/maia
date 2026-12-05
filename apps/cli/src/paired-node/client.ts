import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { MaiaClientError, type ProtocolError } from "@maiaos/sdk";
import * as Cause from "effect/Cause";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import type {
  CliNodeConnection,
  CliNodeConnector,
  CliNodeEffect,
  CliNodeResult,
} from "../local-node/index.js";

import {
  addPairedNode,
  connectPairedNode,
  forgetPairedNode,
  type ForgottenNode,
  listPairedNodes,
  type PairedNode,
  type PairedNodeAddition,
  readPairedNode,
} from "./store.js";

/** What the client reports of a pairing step: the Node's answer, the store's words, or why no answer arrived. */
export const pairingErrorOf = (error: unknown): ProtocolError => {
  if (!(error instanceof MaiaClientError))
    return {
      code: "node_unavailable",
      message: "The Maia Node of this pairing could not be reached.",
      retryable: true,
    };
  const { code, message, remoteError } = error;
  if (remoteError !== undefined) return remoteError;
  if (code === "invalid_request")
    return { code: "invalid_argument", message, retryable: false };
  if (code === "outcome_unknown")
    return { code: "outcome_unknown", message, retryable: false };
  return { code: "node_unavailable", message, retryable: true };
};

/** Runs a store step on this machine's files and reports it as a Node result: the store's words, or why the Node did not answer. */
const asResult = <TValue>(
  effect: Effect.Effect<
    TValue,
    unknown,
    FileSystem.FileSystem | SecureRandom.SecureRandom
  >,
): CliNodeEffect<TValue> =>
  effect.pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.map((value): CliNodeResult<TValue> => ({ ok: true, value })),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed<CliNodeResult<TValue>>({
            error: pairingErrorOf(Cause.squash(cause)),
            ok: false,
          }),
    ),
  );

/** The Nodes one profile joined with a pairing code, kept on this machine (D-228). */
export const makePairedNodeClient = (profile: string | undefined) => ({
  addPairedNode: (
    input: Omit<PairedNodeAddition, "profile">,
  ): CliNodeEffect<PairedNode> =>
    asResult(
      addPairedNode({
        ...input,
        ...(profile === undefined ? {} : { profile }),
      }),
    ),
  forgetPairedNode: (name: string): CliNodeEffect<ForgottenNode> =>
    asResult(forgetPairedNode(profile, name)),
  listPairedNodes: (): CliNodeEffect<readonly PairedNode[]> =>
    asResult(listPairedNodes(profile)),
});

export type PairedNodeCliDependencies = ReturnType<typeof makePairedNodeClient>;

/** A name both paired and registered over SSH: `--node` reaches neither, as a read of every Node refuses it. */
const bothNamed = (name: string) =>
  new MaiaClientError(
    "transport_failure",
    "the name is paired and registered",
    {
      remoteError: {
        code: "invalid_argument",
        message: `Node ${name} is both registered over SSH and paired: remove one with 'maia node pair remove ${name}' or 'maia node remove ${name}'.`,
        retryable: false,
      },
    },
  );

/**
 * Reaches the Node `name` with its paired credential over HTTP when this
 * profile paired one by that name, else through `fallback` (the SSH bridge
 * of a registered Node). One connection serves the invocation: its
 * `node.status` proved the credential once.
 */
export const pairedOr = (input: {
  readonly fallback: CliNodeConnector;
  readonly name: string;
  readonly profile?: string;
  /** Whether a Node registered over SSH holds the name too. */
  readonly registered: (
    options: Parameters<CliNodeConnector>[0],
  ) => Effect.Effect<boolean, never, SecureRandom.SecureRandom>;
}): CliNodeConnector => {
  const cache: { connection?: CliNodeConnection } = {};
  return (options) =>
    Effect.gen(function* () {
      const coordinator = options.principal !== undefined;
      if (!coordinator && cache.connection !== undefined)
        return cache.connection;
      const known = yield* readPairedNode(input.profile, input.name).pipe(
        Effect.provide(NodeFileSystem.layer),
      );
      if (Option.isNone(known)) return yield* input.fallback(options);
      if (yield* input.registered(options))
        return yield* Effect.fail(bothNamed(input.name));
      const paired = yield* connectPairedNode({
        coordinator,
        name: input.name,
        ...(input.profile === undefined ? {} : { profile: input.profile }),
      }).pipe(Effect.provide(NodeFileSystem.layer));
      if (Option.isNone(paired)) return yield* input.fallback(options);
      cache.connection = paired.value;
      return paired.value;
    });
};
