import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type { LocalNodeRequester } from "../request/index.js";

import { makeWebhooksOperations } from "./effect.js";
import type { WebhooksClient } from "./webhooks.js";

export const makeWebhooksClient = (
  request: LocalNodeRequester,
): WebhooksClient =>
  toPromiseClient<WebhooksClient>(
    makeWebhooksOperations(fromPromiseRequester(request)),
  );
