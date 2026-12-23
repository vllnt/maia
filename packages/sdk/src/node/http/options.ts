import {
  nodeApiAuthenticationSchema,
  type NodeApiEndpoint,
  nodeApiEndpointSchema,
  type NodeApiInvocationAuthentication,
  nodeApiInvocationAuthenticationSchema,
  nodeApiLoopbackEndpointSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import { type NodeApiTransportError, transportError } from "./failure.js";
import { platformFetch } from "./fetch.js";

/** A credential the Effect transport reads per request: a token or an Effect that yields one. */
export type NodeApiEffectCredential =
  Effect.Effect<string, unknown> | NodeApiCredential;

/** The Node API transport options with a credential an Effect program may read. */
export type NodeApiEffectTransportOptions = Omit<
  NodeApiTransportOptions,
  "credential"
> & {
  readonly credential: NodeApiEffectCredential;
};

const invalidOptions = () =>
  transportError(
    "transport_failure",
    "The Maia Node API transport options are invalid.",
  );

/**
 * A Session or pairing credential stands alone: it never carries an Invocation
 * attachment or a coordinator mark, and neither does a coordinator.
 */
export const requireSingleAuthority = (
  options: NodeApiEffectTransportOptions,
) =>
  (options.authorizationScheme !== undefined &&
    options.authorizationScheme !== "bearer" &&
    (options.invocationAuthentication !== undefined ||
      options.principal !== undefined)) ||
  (options.principal !== undefined &&
    options.invocationAuthentication !== undefined)
    ? Effect.fail(invalidOptions())
    : Effect.succeed(options);

export const parseOptions = (options: NodeApiEffectTransportOptions) =>
  Effect.try({
    catch: invalidOptions,
    try: () => ({
      authorizationScheme: options.authorizationScheme ?? "bearer",
      credential: options.credential,
      // A reach origin takes the plain operator bearer and a pairing credential; every other credential stays on loopback.
      endpoint: (options.authorizationScheme === "session" ||
      options.principal !== undefined ||
      options.invocationAuthentication !== undefined
        ? nodeApiLoopbackEndpointSchema
        : nodeApiEndpointSchema
      ).parse(options.endpoint),
      fetch: options.fetch ?? platformFetch(),
      ...(options.principal === undefined
        ? {}
        : { principal: options.principal }),
      ...(options.invocationAuthentication === undefined
        ? {}
        : {
            invocationAuthentication:
              nodeApiInvocationAuthenticationSchema.parse(
                options.invocationAuthentication,
              ),
          }),
    }),
  });

const validateCredential = (token: string) =>
  Effect.try({
    catch: () =>
      transportError(
        "transport_failure",
        "The Maia Node API credential is invalid.",
      ),
    try: () =>
      nodeApiAuthenticationSchema.parse({
        scheme: "maia.node.bearer/v1",
        token,
      }).token,
  });

const credentialUnavailable = () =>
  transportError(
    "transport_failure",
    "The Maia Node API credential is unavailable.",
  );

const readCredentialSource = (
  credential: NodeApiEffectCredential,
): Effect.Effect<string, NodeApiTransportError> => {
  if (typeof credential === "string") return Effect.succeed(credential);
  return Effect.isEffect(credential)
    ? Effect.mapError(credential, credentialUnavailable)
    : Effect.tryPromise({ catch: credentialUnavailable, try: credential });
};

/** The validated bearer token, read once per request. */
export const resolveCredential = (credential: NodeApiEffectCredential) =>
  readCredentialSource(credential).pipe(Effect.flatMap(validateCredential));

type Fetch = typeof globalThis.fetch;

export type NodeApiCredential = (() => Promise<string>) | string;

export type NodeApiTransportOptions = {
  /**
   * `bearer` (the default) sends the operator's profile credential;
   * `session` sends an executor Session's own credential as
   * `Authorization: Maia-Session`, which reaches that Session's role
   * operations and no others and never carries an Invocation attachment;
   * `pairing` sends a one-time pairing code or a paired client's credential
   * as `Authorization: Maia-Pairing`, which also reaches a private-network
   * origin and never carries an Invocation attachment.
   */
  readonly authorizationScheme?: "bearer" | "pairing" | "session";
  readonly credential: NodeApiCredential;
  readonly endpoint: NodeApiEndpoint;
  readonly fetch?: Fetch;
  readonly invocationAuthentication?: NodeApiInvocationAuthentication;
  /**
   * `coordinator` marks an external coordinator's operator requests
   * (`maia mcp`): the Node admits the coordinator tool operations and refuses
   * the rest, so a coordinator never answers an approval or confirms a preview.
   */
  readonly principal?: "coordinator";
};
