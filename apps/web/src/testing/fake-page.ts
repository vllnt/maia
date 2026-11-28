import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import type { SignInPlatform } from "@maiaos/sdk/browser/effect";

import type { BrowserPage } from "../connection";

/** The origin of the fake page: the HTTPS front of a deployment. */
export const ORIGIN = "https://127.0.0.1:8443";

/** One request the page sent to the Node. */
export type Sent = {
  readonly body: string;
  readonly headers: Headers;
  readonly method: string;
  readonly path: string;
};

export type FakePage = {
  /** What happened, in order: `address <address>` and `request <METHOD> <path>`. */
  readonly events: string[];
  readonly fetch: typeof globalThis.fetch;
  readonly page: BrowserPage;
  readonly platform: SignInPlatform;
  readonly sent: Sent[];
  readonly values: Map<string, string>;
};

const bodyText = (body: unknown): string => {
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return typeof body === "string" ? body : "";
};

/** `null`, the one value `Storage` answers for a key it lacks. */
const NONE = JSON.parse("null") as null;

const fakeStorage = (values: Map<string, string>) => ({
  getItem: (key: string) => values.get(key) ?? NONE,
  removeItem: (key: string) => {
    values.delete(key);
  },
  setItem: (key: string, value: string) => {
    values.set(key, value);
  },
});

/** A fetch that records each request in `sent` and `events`, and answers with `answer`. */
const fakeFetch =
  (
    answer: (sent: Sent) => Response,
    sent: Sent[],
    events: string[],
  ): typeof globalThis.fetch =>
  (input, init = {}) => {
    const request: Sent = {
      body: bodyText(init.body),
      headers: new Headers(init.headers),
      method: String(init.method),
      path: new URL(String(input)).pathname,
    };
    sent.push(request);
    events.push(`request ${request.method} ${request.path}`);
    return Promise.resolve(answer(request));
  };

/**
 * A page of fakes: the fetch answers each request with `answer`, the storage
 * is a map, and the address and request events land in order in `events`.
 */
export const fakePage = (
  answer: (sent: Sent) => Response,
  hash = "",
): FakePage => {
  const events: string[] = [];
  const sent: Sent[] = [];
  const values = new Map<string, string>();
  const storage = fakeStorage(values);
  const fetch = fakeFetch(answer, sent, events);
  const location = { hash, origin: ORIGIN, pathname: "/", search: "" };
  const replaceAddress = (address: string) => {
    events.push(`address ${address}`);
  };
  const history: BrowserPage["history"] = {
    replaceState: (_state, _unused, address) => {
      replaceAddress(String(address));
    },
    state: undefined,
  };
  const page = { history, location, sessionStorage: storage };
  const platform = { fetch, location, replaceAddress, storage };
  return { events, fetch, page, platform, sent, values };
};

/** The Node's answer envelope to one request: it names the request it answers. */
const envelopeFor = (sent: Sent, payload: object, status: number): Response => {
  const request: unknown = JSON.parse(sent.body);
  const correlationId =
    typeof request === "object" && request !== null
      ? Reflect.get(request, "messageId")
      : undefined;
  return Response.json(
    {
      correlationId,
      kind: "response",
      messageId: "response_fake",
      payload,
      protocolVersion: MAIA_PROTOCOL_VERSION,
    },
    { status },
  );
};

/** The Node answers an operation with its result. */
export const succeeded = (sent: Sent, result: object): Response =>
  envelopeFor(sent, { ok: true, result }, 200);

/** The Node refuses the request: the session ended, or the code is not one. */
export const refused = (sent: Sent): Response =>
  envelopeFor(
    sent,
    {
      error: {
        code: "authentication_failed",
        message: "Node API panel authentication failed.",
        retryable: false,
      },
      ok: false,
    },
    401,
  );

/** The Node refuses the request with its own code and text, and the kind of `saturated` refusal it names. */
export const failedWith = (
  sent: Sent,
  error: {
    readonly code: string;
    readonly message: string;
    readonly saturation?: "account" | "admission" | "host";
  },
  status = 409,
): Response =>
  envelopeFor(
    sent,
    { error: { ...error, retryable: false }, ok: false },
    status,
  );

const AT = "2026-11-23T08:00:00.000Z";

/** A Project as `project.list` answers it. */
export const projectRecord = (id: string, name: string) => ({
  createdAt: AT,
  id,
  name,
  revision: "1",
  schemaVersion: 1,
  updatedAt: AT,
});

/** A Session as `session.list` answers it, with the fields a test sets on top. */
export const sessionRecord = (id: string, fields: object = {}) => ({
  createdAt: AT,
  id,
  projectId: "project_one",
  revision: "1",
  schemaVersion: 4,
  state: "running",
  updatedAt: AT,
  workspaceId: "workspace_one",
  workspaceRevision: "1",
  ...fields,
});

/** The Node answers a list: the operation's method names the result. */
export const listed = (
  sent: Sent,
  method: string,
  items: readonly object[],
): Response => succeeded(sent, { items, method });
