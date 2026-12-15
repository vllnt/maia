import type {
  SessionPlacementShowParameters,
  SessionPlacementShowResult,
  SessionSearchParameters,
  SessionSearchResult,
} from "@maiaos/sdk";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../local-node/index.js";

/** The reads `session search` and `session placement show` take from the CLI's context. */
export type SessionNavigation = {
  readonly searchSessions: (
    parameters: SessionSearchParameters,
  ) => CliNodeEffect<SessionSearchResult>;
  readonly showSessionPlacement: (
    parameters: SessionPlacementShowParameters,
  ) => CliNodeEffect<SessionPlacementShowResult>;
};

/** Search and placement through this command's Node: the SDK binds each answer to its request. */
export const makeSessionNavigationClient = (
  node: CliNodeOperations,
): SessionNavigation => ({
  searchSessions: (parameters) =>
    node.runNodeClientOperation((client, options) =>
      client.searchSessions(parameters, options),
    ),
  showSessionPlacement: (parameters) =>
    node.runNodeClientOperation((client, options) =>
      client.showSessionPlacement(parameters, options),
    ),
});
