import * as Schema from "effect/Schema";

import {
  agentHarnessEffectSchema,
  agentInstructionEffectSchema,
} from "../agents/effect-schema.js";
import { connectionModelIdEffectSchema } from "../connection/effect-schema.js";
import { nativeExecutorEffectSchema } from "../discovery/effect-schema.js";
import {
  displayNameEffectSchema,
  protocolIdentifierEffectSchema as id,
} from "../envelope/effect-schema.js";
import { localPathEffectSchema } from "../project-workspace/effect-schema.js";
import {
  routineScheduleEffectSchema,
  routineTemplateEffectSchema,
} from "../routine/effect-schema.js";
import { sessionEffortEffectSchema } from "../session/effect-schema.js";

import {
  MAX_MIGRATION_CHECK_ITEMS,
  MAX_MIGRATION_CHECK_TEXT,
} from "./policy.js";

/** A folder a Project would register from, with the command ID its import would use. */
const projectItem = Schema.Struct({
  class: Schema.Literal("projects"),
  commandId: id,
  rootPath: localPathEffectSchema,
});

/**
 * An Agent to create, as an import would define it: its effort, and the
 * model with the Connection that serves it, when it names them. `projectId`
 * is absent while its Project is still to create.
 */
const agentItem = Schema.Struct({
  class: Schema.Literal("agents"),
  connectionId: Schema.optional(id),
  effort: Schema.optional(sessionEffortEffectSchema),
  harness: agentHarnessEffectSchema,
  instruction: agentInstructionEffectSchema,
  model: Schema.optional(connectionModelIdEffectSchema),
  name: displayNameEffectSchema,
  projectId: Schema.optional(id),
});

/**
 * A routine to create. `template` is absent while its Project or Agent is
 * still to create; the Node then checks its schedule alone.
 */
const routineItem = Schema.Struct({
  class: Schema.Literal("routines"),
  schedule: routineScheduleEffectSchema,
  template: Schema.optional(routineTemplateEffectSchema),
});

/**
 * A native session to adopt. `projectId` is absent while its Project is
 * still to create.
 */
const sessionItem = Schema.Struct({
  class: Schema.Literal("sessions"),
  executor: nativeExecutorEffectSchema,
  projectId: Schema.optional(id),
});

/**
 * The items of a migration plan the plan forecasts as `create`, each as the
 * apply would send it, and the actor `--accountable` names, if any.
 */
export const migrationPlanCheckParametersEffectSchema = Schema.Struct({
  accountableActorId: Schema.optional(id),
  items: Schema.Array(
    Schema.Union([projectItem, agentItem, routineItem, sessionItem]),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_MIGRATION_CHECK_ITEMS)),
});

const text = Schema.String.check(
  Schema.isBetweenLength(1, MAX_MIGRATION_CHECK_TEXT),
);

/**
 * What an item still needs before the Node takes it: the accountable actor
 * `--accountable` must name, the system-default Connection of an executor,
 * or a grant of a Connection to the item's Project.
 */
const needsEffectSchema = Schema.Struct({
  accountableActorId: Schema.optional(id),
  connection: Schema.optional(
    Schema.Struct({ executor: nativeExecutorEffectSchema }),
  ),
  grant: Schema.optional(
    Schema.Struct({
      connectionId: id,
      projectId: Schema.optional(id),
    }),
  ),
});

/** The Node would take the item now. */
const createForecast = Schema.Struct({ forecast: Schema.Literal("create") });

/** The Node would refuse the item: its error code, its message and one way to fix it. */
const refuseForecast = Schema.Struct({
  code: id,
  fix: text,
  forecast: Schema.Literal("refuse"),
  needs: Schema.optional(needsEffectSchema),
  reason: text,
});

/** One forecast per item, in the order of the request's items. */
export const migrationPlanCheckResultEffectSchema = Schema.Struct({
  items: Schema.Array(Schema.Union([createForecast, refuseForecast])).check(
    Schema.isMaxLength(MAX_MIGRATION_CHECK_ITEMS),
  ),
  method: Schema.Literal("migration.plan.check"),
});

export const migrationRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("migration.plan.check"),
  parameters: migrationPlanCheckParametersEffectSchema,
});

export const migrationResultEffectSchema = migrationPlanCheckResultEffectSchema;
