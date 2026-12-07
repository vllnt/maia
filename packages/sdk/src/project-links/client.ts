import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type { LocalNodeRequester } from "../request/index.js";

import { makeProjectLinksOperations } from "./effect.js";
import type { ProjectLinksClient } from "./project-links.js";

export const makeProjectLinksClient = (
  request: LocalNodeRequester,
): ProjectLinksClient =>
  toPromiseClient<ProjectLinksClient>(
    makeProjectLinksOperations(fromPromiseRequester(request)),
  );
