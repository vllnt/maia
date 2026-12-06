import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type { LocalNodeRequester } from "../request/index.js";

import { makeMcpServersOperations } from "./effect.js";
import type { McpServersClient } from "./mcp-servers.js";

export const makeMcpServersClient = (
  request: LocalNodeRequester,
): McpServersClient =>
  toPromiseClient<McpServersClient>(
    makeMcpServersOperations(fromPromiseRequester(request)),
  );
