import { nextCompactId } from "@maiaos/client-core/id-generator";
import { orderExecutionWorkspaces } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../connection";

import { type Attempt, createParameters, type NewSessionRequest } from "./form";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/** Said when the Project has no Workspace to create a Session in. */
export const NO_WORKSPACE =
  "The Project has no ready Workspace to create a Session in.";

/** The Workspace a new Session of the Project belongs to: the one the SDK orders first among the ready ones. */
const projectWorkspace = (projectId: string) =>
  readNode((client, options) =>
    client.listWorkspaces(
      { afterCursor: "0", limit: PAGE_SIZE, projectId },
      options,
    ),
  ).pipe(
    Effect.mapError((fault): WriteFailure => ({ text: FAULT_MESSAGES[fault] })),
    Effect.flatMap(({ items }) => {
      const [first] = orderExecutionWorkspaces(items);
      return first === undefined
        ? Effect.fail<WriteFailure>({ text: NO_WORKSPACE })
        : Effect.succeed(first.id);
    }),
  );

/** A new Session the Node created, and where it belongs. */
export type Created = {
  readonly projectId: string;
  readonly sessionId: string;
};

/**
 * Creates a Session in a Project: `workspace.list` names the Workspace, then
 * `session.create` records the Session under `commandId`; nothing starts it. Pass the command ID
 * of the last attempt to retry it, so the Node answers the same command once.
 */
export const createSession = (
  request: NewSessionRequest,
  commandId: string,
): Effect.Effect<Created, WriteFailure, Connection> =>
  Effect.gen(function* () {
    const workspaceId = yield* projectWorkspace(request.projectId);
    const { session } = yield* writeNode(
      (client, call) =>
        client.createSession(
          createParameters(request, workspaceId, call.commandId),
          call.options,
        ),
      commandId,
    );
    return { projectId: request.projectId, sessionId: session.id };
  });

/** The attempt to send: the last one's command ID for the same request, else a fresh one. */
export const attemptFor = (
  request: NewSessionRequest,
  reused?: string,
): Effect.Effect<Attempt> =>
  reused === undefined
    ? Effect.map(nextCompactId("command"), (commandId) => ({
        commandId,
        request,
      }))
    : Effect.succeed({ commandId: reused, request });
