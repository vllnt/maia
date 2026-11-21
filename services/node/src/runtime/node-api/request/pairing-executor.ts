import {
  type LocalNodeRequestEnvelope,
  type PairingRedeemResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import { type LocalNodeRequestOutcome, successResponse } from "./executor.js";

type PairingRole = "operator" | "reader";

/** What a pairing secret resolves to: a client's credential with its role, or a code that may redeem. */
export type PairingSecretPrincipal =
  | {
      readonly clientId: string;
      readonly kind: "credential";
      readonly pairingId: string;
      readonly role: PairingRole;
    }
  | { readonly kind: "code"; readonly pairingId: string };

export type PairingCredentialExecutorInput = {
  /** Runs an operation the credential's role admits, as the Node's operator. */
  readonly delegate: (
    request: LocalNodeRequestEnvelope,
  ) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;
  /** Uses up the code of one pairing for one client; a later call finds none. */
  readonly redeem: (input: {
    readonly clientId: string;
    readonly commandId: string;
    readonly pairingId: string;
  }) => Effect.Effect<Omit<PairingRedeemResult, "method">, NodeRuntimeError>;
  /** Every failure is `authentication_failed` and names why. */
  readonly resolve: (
    secret: string,
  ) => Effect.Effect<PairingSecretPrincipal, NodeRuntimeError>;
};

export type PairingCredentialRequestExecutor = (
  request: LocalNodeRequestEnvelope,
  secret: string,
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

/**
 * Whoever sets up access works through a person on the Node, never through a
 * credential, whatever role that credential holds.
 */
const ACCESS_HANDLERS: ReadonlySet<string> = new Set(["pairing", "reach"]);

/**
 * The registry decides what a role reaches, so a new operation stays out of
 * both roles until the registry gives it a risk. A reader holds the
 * operations that read; an operator holds every registered operation except
 * access setup. Both read `node.status`.
 */
const ROLE_OPERATIONS: Readonly<Record<PairingRole, ReadonlySet<string>>> =
  (() => {
    const admitted = MAIA_FEATURE_OPERATIONS.filter(
      ({ nodeHandler }) => !ACCESS_HANDLERS.has(nodeHandler),
    );
    return {
      operator: new Set([
        "node.status",
        ...admitted.map(({ method }) => method),
      ]),
      reader: new Set([
        "node.status",
        ...admitted
          .filter(({ policy }) => policy.risk === "read")
          .map(({ method }) => method),
      ]),
    };
  })();

const denied = (message: string) =>
  makeNodeRuntimeError(SESSION_ROLE_DENIED_ERROR_CODE, message);

const redeemOnly = (method: string) =>
  denied(
    `A pairing code redeems itself with node.pairing.redeem and calls nothing else, not ${method}.`,
  );

const roleDenied = (role: PairingRole, method: string) =>
  denied(
    `The ${role} role of this pairing credential does not allow ${method}.`,
  );

/** A code redeems with `node.pairing.redeem` and nothing else. */
const redeemWithCode = (
  input: PairingCredentialExecutorInput,
  request: LocalNodeRequestEnvelope,
  pairingId: string,
) => {
  const { messageId, payload } = request;
  if (payload.method !== "node.pairing.redeem")
    return Effect.fail(redeemOnly(payload.method));
  const { clientId, commandId } = payload.parameters;
  return input.redeem({ clientId, commandId, pairingId }).pipe(
    Effect.map((receipt): LocalNodeRequestOutcome => ({
      response: successResponse(
        { ...receipt, method: payload.method },
        messageId,
      ),
      stop: false,
    })),
  );
};

/**
 * Authenticates a pairing secret, then admits what that secret is for: a code
 * redeems once, a credential runs the operations of its role. The resolution
 * and the role gate change nothing, so a refusal runs before any handler or
 * write to storage.
 */
export const makePairingCredentialRequestExecutor =
  (input: PairingCredentialExecutorInput): PairingCredentialRequestExecutor =>
  (request, secret) =>
    Effect.gen(function* () {
      const principal = yield* input.resolve(secret);
      if (principal.kind === "code")
        return yield* redeemWithCode(input, request, principal.pairingId);
      const { method } = request.payload;
      if (!ROLE_OPERATIONS[principal.role].has(method))
        return yield* Effect.fail(roleDenied(principal.role, method));
      return yield* input.delegate(request).pipe(
        Effect.annotateLogs({
          clientId: principal.clientId,
          pairingId: principal.pairingId,
        }),
      );
    });
