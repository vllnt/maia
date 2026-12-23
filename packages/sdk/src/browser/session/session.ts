import { NODE_API_PANEL_SESSION_PATH } from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  clientLayer,
  sessionHeaders,
  withDeadline,
} from "../exchange/index.js";

/** The part of the browser's `Storage` that keeps the session value. */
export type SessionStorage = {
  readonly getItem: (key: string) => null | string;
  readonly removeItem: (key: string) => void;
  readonly setItem: (key: string, value: string) => void;
};

/** The key the session value lives under in the origin's session storage. */
export const PANEL_SESSION_STORAGE_KEY = "maia.panel.session";

/**
 * Where a page load leaves the panel: signed in, refused a sign-in code, or
 * holding no session at all.
 */
export type SignIn = "refused" | "signed-in" | "signed-out";

/** The browser APIs a request to the Node's session path touches; the page passes its own, a test its fakes. */
export type SessionPlatform = {
  readonly fetch?: typeof globalThis.fetch;
  /** The origin that serves the panel: its `origin` is where the requests go. */
  readonly location: { readonly origin: string };
  /** The origin's session storage; absent where the browser blocks it. */
  readonly storage?: SessionStorage;
};

/** The browser APIs a page load's sign-in touches. */
export type SignInPlatform = SessionPlatform & {
  readonly location: {
    readonly hash: string;
    readonly origin: string;
    readonly pathname: string;
    readonly search: string;
  };
  /** Replaces the page address without a navigation: `history.replaceState`. */
  readonly replaceAddress: (address: string) => void;
};

const CODE_PARAMETER = "code";

/** The one-time code the `#code=` fragment carries, if any. */
const codeOf = (hash: string): string | undefined => {
  const value = new URLSearchParams(hash.replace(/^#/u, "")).get(
    CODE_PARAMETER,
  );
  return value === null || value === "" ? undefined : value;
};

/**
 * The one-time code a person pasted: the sign-in link `maia panel open`
 * printed, whose `#code=` fragment carries it, or the bare code. A link with
 * no code, or nothing, holds none.
 */
export const codeOfPaste = (pasted: string): string | undefined => {
  // A link that wrapped across lines still holds one code: no code carries
  // whitespace.
  const text = pasted.replaceAll(/\s/gu, "");
  const fragment = text.indexOf("#");
  if (fragment !== -1) return codeOf(text.slice(fragment));
  return text === "" ? undefined : text;
};

/** The stored session value. Storage that throws (a private window, blocked site data) reads as empty. */
export const readSession = (
  storage?: SessionStorage,
): Option.Option<string> => {
  try {
    return Option.fromNullishOr(storage?.getItem(PANEL_SESSION_STORAGE_KEY));
  } catch {
    return Option.none();
  }
};

const writeSession = (storage: SessionStorage | undefined, value: string) =>
  Effect.sync(() => {
    try {
      storage?.setItem(PANEL_SESSION_STORAGE_KEY, value);
    } catch {
      // Storage refused the value: a reload of this page asks for a new code.
    }
  });

/** Forgets the session value, as a refusal or a sign-out leaves it useless. */
export const clearSession = (storage?: SessionStorage) => {
  try {
    storage?.removeItem(PANEL_SESSION_STORAGE_KEY);
  } catch {
    // Storage that throws holds no value to forget.
  }
};

const grantSchema = Schema.Struct({ session: Schema.String });

/** Redeems the code at the Node: the cookie half arrives as a cookie, the header half in the body. */
const redeem = (platform: SessionPlatform, code: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = yield* HttpClientRequest.post(
      `${platform.location.origin}${NODE_API_PANEL_SESSION_PATH}`,
    ).pipe(HttpClientRequest.bodyJson({ code }));
    const response = yield* client.execute(request);
    if (response.status !== 200) return yield* Effect.fail("refused");
    const grant = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(grantSchema)),
    );
    return grant.session;
  }).pipe(Effect.scoped, Effect.provide(clientLayer(platform.fetch)));

/**
 * Whether the Node confirmed it ended the session: `confirmed` on a 2xx
 * answer to the sign-out, `unconfirmed` on any other answer or none.
 */
export type Revocation = "confirmed" | "unconfirmed";

/** Asks the Node to end the session: the cookie rides along, and the session value goes in its header. */
const revoke = (platform: SessionPlatform, session: Option.Option<string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.delete(
        `${platform.location.origin}${NODE_API_PANEL_SESSION_PATH}`,
      ).pipe(HttpClientRequest.setHeaders(sessionHeaders(session))),
    );
    return response.status >= 200 && response.status < 300
      ? ("confirmed" as const)
      : ("unconfirmed" as const);
  }).pipe(
    Effect.scoped,
    withDeadline,
    Effect.provide(clientLayer(platform.fetch)),
  );

/**
 * Ends the page's session: forgets the stored session value first, runs
 * `afterClear` (such as telling the origin's other tabs, which must not
 * wait on the Node), then asks the Node to end the session with that value,
 * and says whether the Node confirmed it. It never fails, even when
 * `afterClear` does. A reload or a closed tab while the request waits finds
 * no session value. When the request fails (offline, a 5xx, no answer in 30
 * seconds) the revocation is `unconfirmed`: the Node's cookie lasts until it
 * expires, but the panel holds no session value, and the Node needs the
 * cookie and that value together, so this page cannot act on it.
 */
export const endSession = (
  platform: SessionPlatform,
  afterClear: Effect.Effect<void> = Effect.void,
): Effect.Effect<Revocation> =>
  Effect.suspend(() => {
    const session = readSession(platform.storage);
    clearSession(platform.storage);
    // A defect in the after-clear step must not stop the revocation or the sign-out.
    return Effect.ignoreCause(afterClear).pipe(
      Effect.andThen(revoke(platform, session)),
      Effect.catch(() => Effect.succeed<Revocation>("unconfirmed")),
    );
  });

/**
 * Redeems a one-time code at the Node and keeps the session value it returns
 * in the origin's session storage. A code the Node refuses leaves no session
 * value behind.
 */
export const redeemCode = (
  platform: SessionPlatform,
  code: string,
): Effect.Effect<SignIn> =>
  redeem(platform, code).pipe(
    Effect.flatMap((session) => writeSession(platform.storage, session)),
    Effect.as<SignIn>("signed-in"),
    Effect.catch(() =>
      Effect.sync((): SignIn => {
        clearSession(platform.storage);
        return "refused";
      }),
    ),
  );

/**
 * Starts the page's session. A `#code=` fragment leaves the address before
 * any request, so no reload, bookmark or history entry keeps the code; the
 * code is then redeemed once at the Node, and the session value it returns is
 * kept in the origin's session storage. With no code, the page keeps a
 * stored session value: the Node refuses it later if it expired.
 */
export const startSession = (platform: SignInPlatform): Effect.Effect<SignIn> =>
  Effect.gen(function* () {
    const { hash, pathname, search } = platform.location;
    const code = codeOf(hash);
    if (code === undefined)
      return Option.isNone(readSession(platform.storage))
        ? "signed-out"
        : "signed-in";
    yield* Effect.sync(() => {
      platform.replaceAddress(`${pathname}${search}`);
    });
    return yield* redeemCode(platform, code);
  });
