import { Predicate } from "effect";
import * as Schema from "effect/Schema";

import {
  boardTaskCreateToolInputEffectSchema,
  boardTaskListToolInputEffectSchema,
} from "../board/effect-schema.js";
import { prMergeToolInputEffectSchema } from "../github/merge/effect-schema.js";
import { localNodeRequestPayloadEffectSchema } from "../local-node/effect-schema.js";
import {
  projectPageCreateToolInputEffectSchema,
  projectPagePatchToolInputEffectSchema,
} from "../project-page/effect-schema.js";
import {
  sessionShowParametersEffectSchema,
  sessionSwitchPreviewParametersEffectSchema,
} from "../session/effect-schema.js";
import { sessionGitShipToolInputEffectSchema } from "../session/ship/effect-schema.js";
import { sessionToolsShowParametersEffectSchema } from "../session-tool/effect-schema.js";
import {
  triggerCancelToolInputEffectSchema,
  triggerCreateToolInputEffectSchema,
  triggerListToolInputEffectSchema,
} from "../trigger/effect-schema.js";

const collectParameters = (
  schema: unknown,
  found: Map<string, Schema.Top>,
): void => {
  if (
    Predicate.hasProperty(schema, "members") &&
    Array.isArray(schema.members)
  ) {
    schema.members.forEach((member: unknown) => {
      collectParameters(member, found);
    });
    return;
  }
  if (!Predicate.hasProperty(schema, "fields")) return;
  const fields: unknown = schema.fields;
  if (
    Predicate.hasProperty(fields, "method") &&
    Predicate.hasProperty(fields.method, "literal") &&
    Predicate.isString(fields.method.literal) &&
    Predicate.hasProperty(fields, "parameters") &&
    Schema.isSchema(fields.parameters)
  )
    found.set(fields.method.literal, fields.parameters);
};

/** Each request's parameters, read from the protocol's own request union. */
export const requestParametersEffectSchemas = (): ReadonlyMap<
  string,
  Schema.Top
> => {
  const found = new Map<string, Schema.Top>();
  collectParameters(localNodeRequestPayloadEffectSchema, found);
  return found;
};

/** The worktree path option belongs to operator reads. */
export const coordinatorToolInputEffectSchemas: ReadonlyMap<
  string,
  Schema.Top
> = new Map([
  [
    "session.show",
    Schema.Struct({
      sessionId: sessionShowParametersEffectSchema.fields.sessionId,
    }),
  ],
]);

/**
 * Session tools also use compact schemas for structured Project page inputs
 * and the trigger tools, and narrow ones for a ship and a merge, and a
 * Session lists its own tools and triggers, so neither listing names a
 * Session. A board task create or list names neither a priority nor the
 * intake and review states, which a person sets and reads.
 */
export const sessionToolInputEffectSchemas: ReadonlyMap<string, Schema.Top> =
  new Map<string, Schema.Top>([
    ...coordinatorToolInputEffectSchemas,
    ["board.task.create", boardTaskCreateToolInputEffectSchema],
    ["board.task.list", boardTaskListToolInputEffectSchema],
    ["pr.merge.preview", prMergeToolInputEffectSchema],
    ["project.page.create", projectPageCreateToolInputEffectSchema],
    ["project.page.patch", projectPagePatchToolInputEffectSchema],
    ["session.git.ship.preview", sessionGitShipToolInputEffectSchema],
    [
      "session.switch.preview",
      Schema.Struct({
        commandId: sessionSwitchPreviewParametersEffectSchema.fields.commandId,
        sessionId: sessionSwitchPreviewParametersEffectSchema.fields.sessionId,
        target: sessionSwitchPreviewParametersEffectSchema.fields.target,
      }),
    ],
    [
      "session.tools.show",
      Schema.Struct({
        load: sessionToolsShowParametersEffectSchema.fields.load,
      }),
    ],
    ["trigger.cancel", triggerCancelToolInputEffectSchema],
    ["trigger.create", triggerCreateToolInputEffectSchema],
    ["trigger.list", triggerListToolInputEffectSchema],
  ]);
