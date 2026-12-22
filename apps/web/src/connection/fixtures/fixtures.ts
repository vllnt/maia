/**
 * TEST INFRASTRUCTURE. Named faults a development or test front lays over
 * the seeded Node, chosen by `?mock=<name>` on the page's address: the
 * page's own requests stay untouched, and the front answers some
 * operations in the Node's own error envelope instead of forwarding them.
 * `scripts/front/front.ts` alone imports this, and applies it when its caller
 * turns fixtures on; the production server and the static export never do,
 * so a selector in their address changes nothing. A fixture refuses or
 * drops: it never answers a write as done.
 */
import {
  MAIA_PROTOCOL_VERSION,
  protocolErrorEnvelopeSchema,
} from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { Option, Schema } from "effect";

/**
 * - `offline`: the Node never answers; every request and upgrade drops.
 * - `refused`: the Node refuses every operation to this session.
 * - `reader`: a session that may read; the Node refuses every write.
 * - `rate-limited`: the account has no room; the Node refuses every write.
 */
export const FIXTURES = [
  "offline",
  "rate-limited",
  "reader",
  "refused",
] as const;

export type Fixture = (typeof FIXTURES)[number];

/** The cookie that carries the page's fixture to its operation requests, on the front's origin. */
export const FIXTURE_COOKIE = "maia-fixture";

/** The fixture an address or a cookie names; none for any other value. */
export const fixtureOf = (
  value: null | string | undefined,
): Fixture | undefined => FIXTURES.find((fixture) => fixture === value);

/** The fixture a request's `Cookie` header carries, which the page's last load chose. */
export const fixtureOfCookie = (
  header: string | undefined,
): Fixture | undefined =>
  fixtureOf(
    new RegExp(`(?:^|;\\s*)${FIXTURE_COOKIE}=([^;]+)`, "u").exec(
      header ?? "",
    )?.[1],
  );

/**
 * The `Set-Cookie` of a page load at `url`: it keeps the fixture the
 * address's `?mock=` names for the page's requests, or clears it when the
 * address names none, so a reload keeps the fixture and a plain address
 * drops it.
 */
export const fixtureCookieOf = (url: string | undefined): string => {
  const named = fixtureOf(
    new URL(url ?? "/", "https://front.invalid").searchParams.get("mock"),
  );
  return named === undefined
    ? `${FIXTURE_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict; Secure`
    : `${FIXTURE_COOKIE}=${named}; Path=/; SameSite=Strict; Secure`;
};

/** What the front does with one operation: forward it, drop it, or answer it. */
export type FixtureAnswer =
  | { readonly body: string; readonly kind: "answer"; readonly status: number }
  | { readonly kind: "drop" }
  | { readonly kind: "forward" };

const FORWARD: FixtureAnswer = { kind: "forward" };

/** Whether the registry names `method` a read; an operation it does not name counts as one. */
const isRead = (method: string): boolean =>
  (MAIA_FEATURE_OPERATIONS.find((operation) => operation.method === method)
    ?.policy.risk ?? "read") === "read";

type Refusal = {
  readonly code: string;
  readonly message: string;
  readonly saturation?: "account";
  readonly status: number;
};

const DENIED: Refusal = {
  code: "role_denied",
  message: "The reader role may not do this.",
  status: 403,
};

const NO_ROOM: Refusal = {
  code: "saturated",
  message: "The account reached its usage limit. Try again after it resets.",
  saturation: "account",
  status: 429,
};

/** The Node's error envelope for `refusal`, checked against the protocol's schema. */
const refusalOf = (
  messageId: string,
  { status, ...error }: Refusal,
): FixtureAnswer => ({
  body: JSON.stringify(
    protocolErrorEnvelopeSchema.parse({
      correlationId: messageId,
      kind: "response",
      messageId: `fixture_${messageId}`,
      payload: { error: { ...error, retryable: false }, ok: false },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }),
  ),
  kind: "answer",
  status,
});

const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      messageId: Schema.String,
      payload: Schema.Struct({ method: Schema.String }),
    }),
  ),
);

/** The request's operation and message id, from its envelope; none for a body that holds no operation. */
export const requestOf = (
  body: string,
): undefined | { readonly messageId: string; readonly method: string } =>
  Option.getOrUndefined(
    Option.map(decodeRequest(body), ({ messageId, payload }) => ({
      messageId,
      method: payload.method,
    })),
  );

/** What `fixture` does with one operation request whose envelope is `body`. */
export const fixtureAnswer = (
  fixture: Fixture,
  body: string,
): FixtureAnswer => {
  if (fixture === "offline") return { kind: "drop" };
  const request = requestOf(body);
  if (request === undefined) return FORWARD;
  if (fixture === "refused") return refusalOf(request.messageId, DENIED);
  if (isRead(request.method)) return FORWARD;
  return refusalOf(request.messageId, fixture === "reader" ? DENIED : NO_ROOM);
};
