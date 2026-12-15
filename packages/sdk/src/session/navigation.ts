import type {
  SessionPlacementShowParameters,
  SessionPlacementShowResult,
  SessionSearchParameters,
  SessionSearchResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * Finding where a Session goes and where one is: whether this Node would
 * take a new Session of an executor, and a search over what Sessions say.
 * Each answer matches its request: the executor the request named, and hits
 * of the one Project it named.
 */
export type SessionNavigationClient = {
  /** One page of Session titles and turn text that match the query. */
  readonly searchSessions: (
    parameters: SessionSearchParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionSearchResult>;
  /** Whether this Node would take one more Session of the executor now, and why not. It places nothing. */
  readonly showSessionPlacement: (
    parameters: SessionPlacementShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionPlacementShowResult>;
};
