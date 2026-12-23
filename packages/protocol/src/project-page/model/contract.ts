import {
  inputSchemaFor,
  makeEffectRuntimeSchema,
} from "../../runtime-schema/effect-schema.js";
import {
  type InferRuntimeSchema,
  namedRuntimeSchema,
} from "../../runtime-schema/index.js";

import {
  PROJECT_PAGE_SCHEMA_VERSION as schemaVersion,
  projectPageActorEffectSchema,
  projectPageBlockAddOpEffectSchema,
  projectPageBlockContentEffectSchema,
  projectPageBlockDefinitionEffectSchema,
  projectPageBlockEffectSchema,
  projectPageBlockFieldsEffectSchema,
  projectPageBlockSetFieldsEffectSchema,
  projectPageBlockSetOpEffectSchema,
  projectPageEffectSchema,
  projectPageLayoutOpEffectSchema,
  projectPagePatchOpEffectSchema,
  projectPageSummaryEffectSchema,
} from "./effect-schema.js";

const make = makeEffectRuntimeSchema;

const named = namedRuntimeSchema;

export const projectPageBlockContentSchema = make(
  projectPageBlockContentEffectSchema,
);
/** A block's type and its body, typed per type. */
export type ProjectPageBlockContent = InferRuntimeSchema<
  typeof projectPageBlockContentSchema
>;
/** A block's id, purpose, keeper and editors. */
export const projectPageBlockFieldsSchema = make(
  projectPageBlockFieldsEffectSchema,
);
/** The fields of a `block.set` beside the block's content. */
export const projectPageBlockSetFieldsSchema = make(
  projectPageBlockSetFieldsEffectSchema,
);
export const projectPageActorSchema = make(projectPageActorEffectSchema);
export type ProjectPageActor = InferRuntimeSchema<
  typeof projectPageActorSchema
>;
export const projectPageSummarySchema = make(projectPageSummaryEffectSchema);
export type ProjectPageSummary = InferRuntimeSchema<
  typeof projectPageSummarySchema
>;

export type ProjectPageBlockDefinition = ProjectPageBlockContent &
  InferRuntimeSchema<typeof projectPageBlockFieldsSchema>;
export const projectPageBlockDefinitionSchema =
  named<ProjectPageBlockDefinition>()(
    make(projectPageBlockDefinitionEffectSchema),
  );
export type ProjectPageBlock = ProjectPageBlockDefinition & {
  readonly keeper: string;
  readonly revision: string;
};
export const projectPageBlockSchema = named<ProjectPageBlock>()(
  make(projectPageBlockEffectSchema),
);
export type ProjectPage = ProjectPageSummary & {
  readonly blocks: readonly ProjectPageBlock[];
};
export const projectPageSchema = named<ProjectPage>()(
  make(projectPageEffectSchema),
);

/** A move, an archive or a `page.set`. */
export const projectPageLayoutOpSchema = make(projectPageLayoutOpEffectSchema);
export type ProjectPageBlockSetOp = ProjectPageBlockContent &
  InferRuntimeSchema<typeof projectPageBlockSetFieldsSchema>;
export type ProjectPageBlockAddOp = {
  readonly after?: string | undefined;
  readonly before?: string | undefined;
  readonly block: ProjectPageBlockDefinition;
  readonly op: "block.add";
};
export type ProjectPagePatchOp =
  | InferRuntimeSchema<typeof projectPageLayoutOpSchema>
  | ProjectPageBlockAddOp
  | ProjectPageBlockSetOp;
export const projectPageBlockSetOpSchema = named<ProjectPageBlockSetOp>()(
  make(projectPageBlockSetOpEffectSchema),
);
export const projectPageBlockAddOpSchema = named<ProjectPageBlockAddOp>()(
  make(projectPageBlockAddOpEffectSchema),
);
export const projectPagePatchOpSchema = named<ProjectPagePatchOp>()(
  make(projectPagePatchOpEffectSchema),
);

/**
 * The published JSON Schema (draft-07) of a `maia.page/v1` document,
 * generated from the Page's runtime schema, so an agent or a tool outside
 * Maia validates a Page the way the Node does.
 */
export const projectPageJsonSchema = (): Readonly<Record<string, unknown>> => ({
  title: schemaVersion,
  ...inputSchemaFor(projectPageEffectSchema),
});
