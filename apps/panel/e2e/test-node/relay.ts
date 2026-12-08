import {
  NODE_API_PANEL_OBSERVATION_PATH,
  NODE_API_PANEL_OBSERVATION_TICKET_PATH,
  NODE_API_PANEL_OPERATION_PATH,
  nodeApiHttpRequestSchema,
} from "@maiaos/protocol";
import type { MaiaTransport } from "@maiaos/sdk";
import type { Page, Route } from "@playwright/test";

/** The panel's operation path, matched on any origin the page loads from. */
const OPERATIONS = `**${NODE_API_PANEL_OPERATION_PATH}`;

/** The panel's observation ticket path, matched on any origin the page loads from. */
const TICKETS = `**${NODE_API_PANEL_OBSERVATION_TICKET_PATH}`;

/** A ticket in the Node's format; the relay's observation socket never checks it. */
const RELAY_TICKET = "r".repeat(43);

/** The envelope the panel posted, checked against the Node API's request schema. */
const envelopeOf = (route: Route) =>
  nodeApiHttpRequestSchema.parse(route.request().postDataJSON());

/**
 * Forwards every envelope the panel posts to the test Node through the SDK's
 * Node API transport. The browser's own headers never reach the Node: the
 * transport adds the test Node's credential in place of the panel's session,
 * so a relay spec drives the screens without a sign-in. `served.spec.ts`
 * proves the sign-in and the session against the Node's own panel route.
 *
 * The relay carries no change feed: it hands the page a ticket and holds its
 * observation socket open without a frame, so the screens read on their
 * timers. `served.spec.ts` proves the live feed against the Node itself.
 */
export const relayToNode = async (page: Page, transport: MaiaTransport) => {
  await page.route(OPERATIONS, async (route) => {
    await transport
      .request(envelopeOf(route))
      .then((json) => route.fulfill({ json }))
      .catch(() => route.abort("failed"));
  });
  await page.route(TICKETS, (route) =>
    route.fulfill({ json: { ticket: RELAY_TICKET } }),
  );
  await page.routeWebSocket(
    (url) => url.pathname === NODE_API_PANEL_OBSERVATION_PATH,
    (socket) => {
      socket.onClose(() => socket.close());
    },
  );
};

/** What a spec answers one method with, in place of the Node. */
export type Override =
  /** The Node refuses the request with this protocol error code. */
  | {
      readonly message?: string;
      readonly refusal: string;
      readonly retryable?: true;
    }
  /** The Node answers with this result. */
  | { readonly result: object }
  /** The Node never answers: the browser's request fails. */
  | { readonly silence: true };

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/**
 * The message ID, method, parameters and protocol version of the body the page
 * posted, read as sent. An override answers methods the protocol does not
 * define yet, which no registry schema accepts, so nothing parses the body here.
 */
const postedOf = (route: Route) => {
  const body: unknown = route.request().postDataJSON();
  const payload = fieldOf(body, "payload");
  return {
    messageId: fieldOf(body, "messageId"),
    method: fieldOf(payload, "method"),
    parameters: fieldOf(payload, "parameters"),
    protocolVersion: fieldOf(body, "protocolVersion"),
  };
};

const responseOf = (
  posted: ReturnType<typeof postedOf>,
  answer: Exclude<Override, { silence: true }>,
) => ({
  correlationId: posted.messageId,
  kind: "response",
  messageId: `response_${String(posted.messageId)}`,
  payload:
    "refusal" in answer
      ? {
          error: {
            code: answer.refusal,
            message: answer.message ?? answer.refusal,
            retryable: answer.retryable === true,
          },
          ok: false,
        }
      : { ok: true, result: answer.result },
  protocolVersion: posted.protocolVersion,
});

/**
 * Answers `method` as `handler` says, in place of the Node, and lets every
 * other method through to the relay under it. `method` may be one the protocol
 * does not define yet: the relay takes the body of an overridden request as posted
 * and never parses it; a request that goes on to the Node meets the Node API
 * schema. `handler` gets the request's parameters and the number of this call
 * of the method, counted from 0, and returns the answer, or `undefined` to let
 * that call through too. Register it after `watchPage`: the last route
 * registered answers first. A result must match the SDK's schema for a typed
 * method, as the Node's would.
 */
export const overrideMethod = async (
  page: Page,
  method: string,
  handler: (parameters: unknown, call: number) => Override | undefined,
) => {
  let calls = 0;
  await page.route(OPERATIONS, async (route) => {
    const posted = postedOf(route);
    if (posted.method !== method) {
      await route.fallback();
      return;
    }
    const answer = handler(posted.parameters, calls);
    calls += 1;
    if (answer === undefined) await route.fallback();
    else if ("silence" in answer) await route.abort("failed");
    else await route.fulfill({ json: responseOf(posted, answer) });
  });
};

/** Answers one method with a protocol error, in place of the Node. */
export const refuseMethod = (page: Page, method: string, code: string) =>
  overrideMethod(page, method, () => ({
    message: `Forced ${code}.`,
    refusal: code,
  }));
