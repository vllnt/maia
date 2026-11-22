import * as http from "node:http";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

import type { MaiaConfig } from "@maiaos/agent/config";
import { Config, Effect, FileSystem, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

/**
 * Node 24.14 added `setGlobalProxyFromEnv`, and the pinned `@types/node` 24.13
 * predates it. The engine pin of 24.22.1 guarantees the function exists. It
 * routes the process's `fetch` and `node:https` calls through the `HTTPS_PROXY`
 * entry, skipping the hosts of the `NO_PROXY` entry; the returned function
 * puts the earlier setting back.
 */
type ProcessProxyApi = {
  readonly setGlobalProxyFromEnv: (
    environment: Readonly<Record<string, string>>,
  ) => () => void;
};

const { setGlobalProxyFromEnv: setProcessProxy } =
  http as unknown as ProcessProxyApi;

/**
 * The Node's outbound calls (the release source, update downloads, the model
 * gateway) all go through the platform `fetch`, so one proxy and one set of
 * trusted authorities, set once at start, cover every one of them. Webhook
 * delivery keeps its own connector, which reads no proxy setting; it trusts
 * the same authorities.
 */

/** The variable wins over the `config.toml` key, as everywhere in Maia. */
const variable = (...names: readonly string[]) =>
  Effect.forEach(names, (name) =>
    Effect.orElseSucceed(Config.option(Config.String(name)), Option.none),
  ).pipe(
    Effect.map((values) =>
      Option.firstSomeOf(values).pipe(Option.filter((value) => value !== "")),
    ),
  );

const invalid = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

const installProxy = (
  httpsProxy: Option.Option<string>,
  noProxy: Option.Option<string>,
) =>
  Effect.try({
    // Node's own message quotes the value, and a proxy URL can hold a password.
    catch: () =>
      invalid(
        "The HTTPS proxy is not a valid proxy URL. Check HTTPS_PROXY or network.https_proxy in config.toml.",
      ),
    try: () =>
      Option.match(httpsProxy, {
        onNone: () => Effect.void,
        onSome: (proxy) => {
          const restore = setProcessProxy({
            ["HTTPS_PROXY"]: proxy,
            ...Option.match(noProxy, {
              onNone: () => ({}),
              onSome: (hosts) => ({ ["NO_PROXY"]: hosts }),
            }),
          });
          return Effect.sync(restore);
        },
      }),
  });

const PEM_CERTIFICATE_MARKER = "-----BEGIN CERTIFICATE-----";

const installCaFile = (path: string) =>
  Effect.gen(function* () {
    const pem = yield* FileSystem.FileSystem.pipe(
      Effect.flatMap((fileSystem) => fileSystem.readFileString(path)),
      Effect.mapError(() =>
        invalid("network.ca_file in config.toml could not be read."),
      ),
    );
    const noCertificate = invalid(
      "network.ca_file in config.toml holds no valid PEM certificate.",
    );
    // Node skips text without a PEM block, so a wrong file would fail late, at the first call.
    if (!pem.includes(PEM_CERTIFICATE_MARKER)) {
      return yield* Effect.fail(noCertificate);
    }
    const before = getCACertificates("default");
    yield* Effect.try({
      catch: () => noCertificate,
      try: () => {
        setDefaultCACertificates([...before, pem]);
      },
    });
    return Effect.sync(() => {
      setDefaultCACertificates(before);
    });
  });

/**
 * Routes the process's HTTPS calls through the configured proxy and trusts the
 * configured certificate authorities. `HTTPS_PROXY` and `NO_PROXY` (or their
 * lowercase forms) win over `network.https_proxy`; `NODE_EXTRA_CA_CERTS`,
 * which Node applies at process start, wins over `network.ca_file`. Returns the
 * effect that puts both back. A bad proxy URL or CA file fails at start,
 * naming the setting and never quoting a value.
 */
export const installNetworkSettings = (
  network: MaiaConfig["network"],
): Effect.Effect<
  Effect.Effect<void>,
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const environmentProxy = yield* variable("HTTPS_PROXY", "https_proxy");
    const noProxy = yield* variable("NO_PROXY", "no_proxy");
    const extraAuthorities = yield* variable("NODE_EXTRA_CA_CERTS");
    const restoreProxy = yield* installProxy(
      Option.orElse(environmentProxy, () =>
        Option.fromUndefinedOr(network.httpsProxy),
      ),
      noProxy,
    );
    const restoreAuthorities =
      network.caFile === undefined || Option.isSome(extraAuthorities)
        ? Effect.void
        : yield* installCaFile(network.caFile).pipe(
            Effect.tapError(() => restoreProxy),
          );
    return restoreProxy.pipe(Effect.andThen(restoreAuthorities));
  });

/** The same install, undone when the surrounding scope closes. */
export const applyNetworkSettings = (network: MaiaConfig["network"]) =>
  Effect.acquireRelease(installNetworkSettings(network), (restore) => restore);

/** Node codes for a certificate chain that ends in an authority the process does not trust. */
const UNTRUSTED_CERTIFICATE_CODES: ReadonlySet<string> = new Set([
  "CERT_UNTRUSTED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

const TRUST_ADVICE =
  "The server's certificate is not signed by an authority this Node trusts. Add the authority's PEM file with network.ca_file in config.toml or NODE_EXTRA_CA_CERTS.";

const MAXIMUM_CAUSE_DEPTH = 6;

const isUntrusted = (error: unknown, depth = 0): boolean => {
  if (
    depth >= MAXIMUM_CAUSE_DEPTH ||
    typeof error !== "object" ||
    error === null
  )
    return false;
  const code: unknown = Reflect.get(error, "code");
  const message: unknown = Reflect.get(error, "message");
  return (
    (typeof code === "string" && UNTRUSTED_CERTIFICATE_CODES.has(code)) ||
    (typeof message === "string" && message.endsWith(TRUST_ADVICE)) ||
    isUntrusted(Reflect.get(error, "cause"), depth + 1) ||
    isUntrusted(Reflect.get(error, "reason"), depth + 1)
  );
};

/**
 * `message` with the way out of a certificate trust failure appended, when
 * `cause` is one: a call that fails because the server's authority is not
 * trusted names `network.ca_file` and `NODE_EXTRA_CA_CERTS`. Any other cause
 * leaves `message` unchanged.
 */
export const withTrustAdvice = (message: string, cause: unknown): string =>
  isUntrusted(cause) ? `${message} ${TRUST_ADVICE}` : message;
