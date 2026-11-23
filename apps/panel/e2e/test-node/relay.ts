import { nodeApiHttpRequestSchema } from "@maiaos/protocol";
import type { MaiaTransport } from "@maiaos/sdk";
import type { Page, Route } from "@playwright/test";

/** The panel's operation path, matched on any origin the page loads from. PENDING(#389). */
const OPERATIONS = "**/panel/api/operations";

/** The envelope the panel posted, checked against the Node API's request schema. */
const envelopeOf = (route: Route) =>
  nodeApiHttpRequestSchema.parse(route.request().postDataJSON());

/**
 * Forwards every envelope the panel posts to the test Node through the SDK's
 * Node API transport. The browser's own headers never reach the Node: the
 * transport adds the test Node's credential, which stands in for the browser
 * session the Node does not serve yet (PENDING(#389)).
 */
export const relayToNode = async (page: Page, transport: MaiaTransport) => {
  await page.route(OPERATIONS, async (route) => {
    await transport
      .request(envelopeOf(route))
      .then((json) => route.fulfill({ json }))
      .catch(() => route.abort("failed"));
  });
};

/**
 * Answers one method with a protocol error, in place of the Node, and lets
 * every other request through to the relay under it.
 */
export const refuseMethod = async (
  page: Page,
  method: string,
  code: string,
) => {
  await page.route(OPERATIONS, async (route) => {
    const envelope = envelopeOf(route);
    if (envelope.payload.method !== method) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: {
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${envelope.messageId}`,
        payload: {
          error: { code, message: `Forced ${code}.`, retryable: false },
          ok: false,
        },
        protocolVersion: envelope.protocolVersion,
      },
    });
  });
};
