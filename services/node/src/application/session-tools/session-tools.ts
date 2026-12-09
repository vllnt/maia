import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeDatabaseResource } from "../../storage/database/index.js";

type ToolEditRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method: "session.tools.set.confirm" | "session.tools.set.preview";
  }
>;

/** Tool set edits come from the trusted local operator surface. */
export const executeSessionTools = (
  database: NodeDatabaseResource,
  request: ToolEditRequest,
  wake: (sessionId: string) => Effect.Effect<void>,
) =>
  request.method === "session.tools.set.preview"
    ? database.previewSessionTools({
        actorId: "actor_local_user",
        parameters: request.parameters,
      })
    : database
        .confirmSessionTools({
          actorId: "actor_local_user",
          parameters: request.parameters,
        })
        .pipe(Effect.tap(() => wake(request.parameters.sessionId)));
