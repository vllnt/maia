import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type { LocalNodeRequester } from "../request/index.js";

import { makeInboxOperations } from "./effect.js";
import type { InboxClient } from "./inbox.js";

export const makeInboxClient = (request: LocalNodeRequester): InboxClient =>
  toPromiseClient<InboxClient>(
    makeInboxOperations(fromPromiseRequester(request)),
  );
