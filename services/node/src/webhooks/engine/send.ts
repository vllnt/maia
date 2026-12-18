import { MIN_WEBHOOK_SECRET_BYTES, webhookSpecSchema } from "@maiaos/protocol";
import { Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { buildHookBody } from "../hook/index.js";
import { ConnectorError, signBody } from "../transport/index.js";

import type { Claimed, Settlement } from "./queue.js";

/** What one send needs from the Node. */
export type SendServices = {
  /** True while the hook's creator is the profile's current operator client, with no attachment. */
  readonly authorize: (actorId: string) => Effect.Effect<boolean>;
  /** The pinned fetch for a hook; `allowPrivate` is the hook's own choice. */
  readonly fetch: (allowPrivate: boolean) => typeof globalThis.fetch;
  readonly nodeId: string;
  /** The value of a webhook's signing variable, or an empty string; never logged or stored. A send asks for no name the protocol refuses. */
  readonly secret: (name: string) => Effect.Effect<string>;
};

const retry = (errorClass: string): Settlement => ({
  errorClass,
  kind: "retry",
});

/** Retry after a server error, a throttle or a timeout; any other status is final. */
export const settlementOfStatus = (status: number): Settlement => {
  if (status >= 200 && status < 300) return { kind: "delivered" };
  if (status === 408 || status === 429 || status >= 500)
    return retry(`http_${String(status)}`);
  return { errorClass: `http_${String(status)}`, kind: "dead" };
};

const bodyOf = (claimed: Claimed, nodeId: string, nowIso: string): string =>
  claimed.bodyJson ??
  JSON.stringify(
    buildHookBody({
      context: {},
      deliveryId: claimed.deliveryId,
      draft: {
        data: {},
        eventId: claimed.eventId,
        kind: "webhook.test",
        node: nodeId,
        ts: nowIso,
      },
    }),
  );

const headersOf = (
  claimed: Claimed,
  signed: { readonly signature: string; readonly timestamp: number },
) =>
  Object.fromEntries([
    ["Idempotency-Key", claimed.eventId],
    ["Maia-Delivery-Id", claimed.deliveryId],
    ["Maia-Signature", signed.signature],
    ["Maia-Timestamp", String(signed.timestamp)],
  ]);

const clientLayer = (fetch: typeof globalThis.fetch) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );

const post = (
  services: SendServices,
  claimed: Claimed,
  signed: {
    readonly body: string;
    readonly signature: string;
    readonly timestamp: number;
  },
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.post(claimed.spec.url).pipe(
      HttpClientRequest.setHeaders(headersOf(claimed, signed)),
      HttpClientRequest.bodyText(signed.body, "application/json"),
    );
    const response = yield* client.execute(request);
    return response.status;
  }).pipe(
    Effect.scoped,
    // A receiver gets no trace headers.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.provide(clientLayer(services.fetch(claimed.spec.allowPrivate))),
  );

/**
 * Connector refusals of where the hook sends. They park at once: a retry
 * soon after meets the same answer. A name may resolve elsewhere later, so
 * a redelivery after its DNS changes sends again.
 */
const FINAL_CONNECTOR_CODES: ReadonlySet<string> = new Set([
  "address_refused",
  "insecure_destination",
  "invalid_url",
]);

/** A refusal of the destination parks at once; any other failure retries. */
const settlementOfFailure = (errorClass: string): Settlement =>
  FINAL_CONNECTOR_CODES.has(errorClass)
    ? { errorClass, kind: "dead" }
    : retry(errorClass);

/** The connector's code, found through the HTTP client's error wrapping. */
const failureClass = (error: unknown): string => {
  if (error instanceof ConnectorError) return error.code;
  const cause =
    typeof error === "object" && error !== null && "cause" in error
      ? error.cause
      : undefined;
  return cause === undefined || cause === error
    ? "network"
    : failureClass(cause);
};

const signedBodyOf = (
  services: SendServices,
  claimed: Claimed,
  at: { readonly nowMilliseconds: number; readonly secret: string },
) => {
  const { nowMilliseconds, secret } = at;
  const body = bodyOf(
    claimed,
    services.nodeId,
    new Date(nowMilliseconds).toISOString(),
  );
  const timestamp = Math.floor(nowMilliseconds / 1000);
  const signature = signBody(secret, timestamp, new TextEncoder().encode(body));
  return { body, signature, timestamp };
};

/**
 * One admitted send: the Node checks authority and reads the secret now, and
 * the body goes out signed. Every outcome is a settlement; nothing throws.
 *
 * A webhook stored before the signing rule may name any variable. The Node
 * reads no name that a new webhook could not carry, so such a delivery parks as
 * `secret_refused` with the environment untouched. A value under the
 * protocol's fewest bytes never signs: it settles as a missing one does. A
 * destination the policy refuses parks after one attempt, as
 * `address_refused`, `insecure_destination` or `invalid_url`.
 */
export const sendDelivery = (
  services: SendServices,
  claimed: Claimed,
  nowMilliseconds: number,
): Effect.Effect<Settlement> =>
  Effect.gen(function* () {
    if (!(yield* services.authorize(claimed.actorId)))
      return { errorClass: "authority_lost", kind: "denied" } as const;
    if (!webhookSpecSchema.safeParse(claimed.spec).success)
      return { errorClass: "secret_refused", kind: "dead" } as const;
    const secret = yield* services.secret(claimed.spec.secretEnv);
    if (new TextEncoder().encode(secret).length < MIN_WEBHOOK_SECRET_BYTES)
      return retry("secret_unavailable");
    const signed = signedBodyOf(services, claimed, { nowMilliseconds, secret });
    return yield* post(services, claimed, signed).pipe(
      Effect.map(settlementOfStatus),
      Effect.catch((error) =>
        Effect.succeed(settlementOfFailure(failureClass(error))),
      ),
    );
  });
