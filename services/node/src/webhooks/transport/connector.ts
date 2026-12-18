import { lookup } from "node:dns/promises";
import { type ClientRequest, request as httpRequest } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";

import { Cause, Data, Effect, Exit } from "effect";

import { canonicalAddress, refusalOf } from "./address.js";

/** Why a request never reached the receiver or got no answer. */
export type ConnectorErrorCode =
  | "address_refused"
  | "insecure_destination"
  | "invalid_url"
  | "network"
  | "timeout"
  | "unresolvable";

export class ConnectorError extends Data.TaggedError("ConnectorError")<{
  readonly code: ConnectorErrorCode;
}> {}

export type Resolve = (
  host: string,
) => Effect.Effect<readonly string[], ConnectorError>;

/** One deadline for resolve, connect, send and response headers. */
export const DEFAULT_DEADLINE_MILLISECONDS = 10_000;

const resolveAll: Resolve = (host) =>
  Effect.tryPromise({
    catch: () => new ConnectorError({ code: "unresolvable" }),
    try: () => lookup(host, { all: true, order: "verbatim" }),
  }).pipe(Effect.map((entries) => entries.map((entry) => entry.address)));

/** The addresses of the Node's own interfaces, read at each connect. */
export type InterfaceAddresses = () => readonly string[];

const hostInterfaceAddresses: InterfaceAddresses = () =>
  Object.values(networkInterfaces()).flatMap((entries) =>
    (entries ?? []).map((entry) => entry.address),
  );

const ownSet = (addresses: InterfaceAddresses): ReadonlySet<string> =>
  new Set(addresses().flatMap((address) => canonicalAddress(address) ?? []));

const fail = (code: ConnectorErrorCode) =>
  Effect.fail(new ConnectorError({ code }));

type Target = {
  readonly address: string;
  readonly secure: boolean;
  readonly url: URL;
};

/** Resolves the host once and refuses unless every answer passes the policy. */
const targetOf = (
  url: URL,
  policy: {
    readonly allowPrivate: boolean;
    readonly interfaceAddresses: InterfaceAddresses;
    readonly resolve: Resolve;
  },
): Effect.Effect<Target, ConnectorError> =>
  Effect.gen(function* () {
    const secure = url.protocol === "https:";
    if (
      (!secure && url.protocol !== "http:") ||
      url.username !== "" ||
      url.password !== ""
    ) {
      return yield* fail("invalid_url");
    }
    const host = url.hostname.replaceAll(/^\[|\]$/gu, "");
    const answers = isIP(host) === 0 ? yield* policy.resolve(host) : [host];
    const refusal = refusalOf(answers, {
      allowPrivate: policy.allowPrivate,
      own: ownSet(policy.interfaceAddresses),
      secure,
    });
    if (refusal !== undefined) return yield* fail(refusal);
    return { address: answers[0] ?? "", secure, url };
  });

const requestOptions = (
  target: Target,
  init: RequestInit | undefined,
  signal: AbortSignal,
): RequestOptions => {
  const { address, url } = target;
  const host = url.hostname.replaceAll(/^\[|\]$/gu, "");
  const family = isIP(address);
  return {
    agent: false,
    headers: Object.fromEntries(new Headers(init?.headers)),
    host,
    lookup: (_name, options, callback) => {
      // Node reads any falsy first argument as "no error"; the type wants null.
      const noError = undefined as never;
      if (options.all === true) callback(noError, [{ address, family }]);
      else callback(noError, address, family);
    },
    method: init?.method ?? "POST",
    path: `${url.pathname}${url.search}`,
    port: url.port === "" ? undefined : Number(url.port),
    servername: isIP(host) === 0 ? host : undefined,
    signal,
  };
};

/** The interruption cleanup: destroy the socket and wait for its close. */
const destroyUntilClosed = (
  outgoing: ClientRequest,
  isClosed: () => boolean,
): Effect.Effect<boolean> =>
  Effect.callback<boolean>((done) => {
    if (isClosed()) {
      done(Effect.succeed(true));
      return;
    }
    outgoing.once("close", () => {
      done(Effect.succeed(true));
    });
    outgoing.destroy();
  });

const bodyOf = (init: RequestInit | undefined) => {
  const body = init?.body;
  return typeof body === "string" || body instanceof Uint8Array
    ? body
    : undefined;
};

/** Sends one request to the pinned address and answers its status, dropping the body. */
const sendTo = (
  target: Target,
  init: RequestInit | undefined,
): Effect.Effect<number, ConnectorError> =>
  Effect.callback<number, ConnectorError>((resume, signal) => {
    const outgoing = (target.secure ? httpsRequest : httpRequest)(
      requestOptions(target, init, signal),
      (response) => {
        const status = response.statusCode ?? 0;
        response.once("close", () => {
          resume(Effect.succeed(status));
        });
        response.destroy();
      },
    );
    let closed = false;
    let failed = false;
    outgoing.on("close", () => {
      closed = true;
      if (failed) resume(fail("network"));
    });
    // The failure waits for the socket to close, like every other exit.
    outgoing.on("error", () => {
      failed = true;
      outgoing.destroy();
    });
    outgoing.end(bodyOf(init));
    return destroyUntilClosed(outgoing, () => closed);
  });

/**
 * The `fetch` the webhook HTTP client uses. It connects to the address it
 * validated (the name stays the Host and TLS server name), follows no
 * redirect, reads no proxy setting and drops the response body.
 */
export const makePinnedFetch =
  (options: {
    readonly allowPrivate: boolean;
    readonly deadlineMilliseconds?: number;
    /** Test seam: the Node's own interface addresses; absent, the host's. */
    readonly interfaceAddresses?: InterfaceAddresses;
    readonly resolve?: Resolve;
  }): typeof globalThis.fetch =>
  (input: Request | string | URL, init?: RequestInit) =>
    Effect.runPromiseExit(
      targetOf(new URL(input instanceof Request ? input.url : String(input)), {
        allowPrivate: options.allowPrivate,
        interfaceAddresses:
          options.interfaceAddresses ?? hostInterfaceAddresses,
        resolve: options.resolve ?? resolveAll,
      }).pipe(
        Effect.flatMap((target) => sendTo(target, init)),
        Effect.timeoutOrElse({
          duration:
            options.deadlineMilliseconds ?? DEFAULT_DEADLINE_MILLISECONDS,
          orElse: () => fail("timeout"),
        }),
      ),
      init?.signal === null ? undefined : { signal: init?.signal },
    ).then((exit) => {
      if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
      return new Response(undefined, { status: exit.value });
    });
