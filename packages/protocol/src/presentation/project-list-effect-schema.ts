import * as Schema from "effect/Schema";

import {
  containerShowParametersEffectSchema,
  containerShowResultEffectSchema,
} from "../container/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "./catalog.js";

const revision = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,19}$/u));
const containerId = protocolIdentifierEffectSchema.check(
  Schema.isPattern(/^container_[A-Za-z0-9_-]+$/u),
);
const key = Schema.String.check(
  Schema.isPattern(/^(projects|project_[0-9]{1,3})$/u),
);
const element = Schema.Union([
  Schema.Struct({
    children: Schema.Array(key).check(Schema.isMaxLength(100)),
    props: Schema.Struct({ containerId, revision }),
    type: Schema.Literal("ProjectList"),
  }),
  Schema.Struct({
    children: Schema.Tuple([]),
    props: Schema.Struct({
      projectId: protocolIdentifierEffectSchema,
      revision,
    }),
    type: Schema.Literal("ProjectReference"),
  }),
]);
export const presentationProjectSpecEffectSchema = Schema.Struct({
  elements: Schema.Record(Schema.String, element),
  root: Schema.Literal("projects"),
}).check(
  Schema.makeFilter((value) => {
    const root = value.elements.projects;
    if (root?.type !== "ProjectList") return false;
    const entries = Object.entries(value.elements);
    return (
      entries.length <= 101 &&
      entries.length === root.children.length + 1 &&
      root.children.every(
        (child, index) =>
          child === `project_${String(index)}` &&
          value.elements[child]?.type === "ProjectReference",
      )
    );
  }),
);
const binding = {
  catalogDigest: Schema.Literal(PRESENTATION_CATALOG_DIGEST),
  catalogVersion: Schema.Literal(PRESENTATION_CATALOG_VERSION),
  generation: Schema.Int.check(
    Schema.isBetween({ maximum: 2_147_483_647, minimum: 0 }),
  ),
  viewId: protocolIdentifierEffectSchema,
};
export const presentationProjectListParametersEffectSchema = Schema.Struct({
  ...binding,
  page: containerShowParametersEffectSchema,
});
export const presentationProjectListResultEffectSchema = Schema.Struct({
  ...binding,
  authority: Schema.Literal("operator-local"),
  membershipCursor: Schema.optional(protocolIdentifierEffectSchema),
  method: Schema.Literal("presentation.project-list.show"),
  nodeInstanceId: protocolIdentifierEffectSchema,
  releaseQualified: Schema.Literal(false),
  resources: containerShowResultEffectSchema,
  spec: presentationProjectSpecEffectSchema,
}).check(
  Schema.makeFilter((value) => {
    const root = value.spec.elements.projects;
    if (
      root?.type !== "ProjectList" ||
      root.props.containerId !== value.resources.container.id ||
      root.props.revision !== value.resources.container.revision ||
      root.children.length !== value.resources.projects.length
    )
      return false;
    return value.resources.projects.every((resource, index) => {
      const item = value.spec.elements[`project_${String(index)}`];
      return (
        item?.type === "ProjectReference" &&
        item.props.projectId === resource.id &&
        item.props.revision === resource.revision
      );
    });
  }),
  Schema.makeFilter(
    (value) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= 131_072,
  ),
);
