import * as Schema from "effect/Schema";

import {
  containerListParametersEffectSchema,
  containerListResultEffectSchema,
} from "../container/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "./catalog.js";
import {
  presentationProjectListParametersEffectSchema,
  presentationProjectListResultEffectSchema,
} from "./project-list-effect-schema.js";
import {
  presentationSessionListParametersEffectSchema,
  presentationSessionListResultEffectSchema,
} from "./session-list-effect-schema.js";

// Operator-local unary catalog. Reject actions, expressions, visibility,
// repetition, state and arbitrary props.
const catalog = Schema.Literal(PRESENTATION_CATALOG_VERSION);
const catalogDigest = Schema.Literal(PRESENTATION_CATALOG_DIGEST);
const empty = Schema.Record(Schema.String, Schema.Never);
const generation = Schema.Int.check(
  Schema.isBetween({ maximum: 2_147_483_647, minimum: 0 }),
);
const key = Schema.String.check(
  Schema.isPattern(/^(directory|workspace_[0-9]{1,3})$/u),
);
const reference = Schema.Struct({
  containerId: protocolIdentifierEffectSchema.check(
    Schema.isPattern(/^container_[A-Za-z0-9_-]+$/u),
  ),
  revision: Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,19}$/u)),
});
const element = Schema.Union([
  Schema.Struct({
    children: Schema.Array(key).check(Schema.isMaxLength(100)),
    props: empty,
    type: Schema.Literal("WorkspaceDirectory"),
  }),
  Schema.Struct({
    children: Schema.Tuple([]),
    props: reference,
    type: Schema.Literal("WorkspaceReference"),
  }),
]);
export const presentationSpecEffectSchema = Schema.Struct({
  // Unconstrained keys preserve invalid entries for explicit rejection.
  elements: Schema.Record(Schema.String, element),
  root: Schema.Literal("directory"),
}).check(
  Schema.makeFilter((value) => {
    const entries = Object.entries(value.elements);
    const root = value.elements.directory;
    if (entries.length > 101 || root?.type !== "WorkspaceDirectory")
      return false;
    if (
      new Set(root.children).size !== root.children.length ||
      entries.length !== root.children.length + 1
    )
      return false;
    return root.children.every(
      (child, index) =>
        child === `workspace_${String(index)}` &&
        value.elements[child]?.type === "WorkspaceReference",
    );
  }),
);
export const presentationCatalogParametersEffectSchema = empty;
export const presentationCatalogResultEffectSchema = Schema.Struct({
  actions: Schema.Tuple([]),
  authority: Schema.Literal("operator-local"),
  catalogDigest,
  catalogVersion: catalog,
  components: Schema.Tuple([
    Schema.Literal("WorkspaceDirectory"),
    Schema.Literal("WorkspaceReference"),
    Schema.Literal("ProjectList"),
    Schema.Literal("ProjectReference"),
    Schema.Literal("SessionList"),
    Schema.Literal("SessionReference"),
  ]),
  method: Schema.Literal("presentation.catalog.show"),
  releaseQualified: Schema.Literal(false),
});
export const presentationDirectoryParametersEffectSchema = Schema.Struct({
  catalogDigest,
  catalogVersion: catalog,
  generation,
  page: containerListParametersEffectSchema,
  viewId: protocolIdentifierEffectSchema,
});
export const presentationDirectoryResultEffectSchema = Schema.Struct({
  authority: Schema.Literal("operator-local"),
  catalogDigest,
  catalogVersion: catalog,
  generation,
  method: Schema.Literal("presentation.workspace-directory.show"),
  nodeInstanceId: protocolIdentifierEffectSchema,
  releaseQualified: Schema.Literal(false),
  resources: containerListResultEffectSchema,
  spec: presentationSpecEffectSchema,
  viewId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter((value) => {
    const children = value.spec.elements.directory;
    if (
      children?.type !== "WorkspaceDirectory" ||
      children.children.length !== value.resources.items.length
    )
      return false;
    return value.resources.items.every((resource, index) => {
      const item = value.spec.elements[`workspace_${String(index)}`];
      return (
        item?.type === "WorkspaceReference" &&
        item.props.containerId === resource.id &&
        item.props.revision === resource.revision
      );
    });
  }),
  Schema.makeFilter(
    (value) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= 131_072,
  ),
);
export const presentationRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("presentation.session-list.show"),
    parameters: presentationSessionListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("presentation.project-list.show"),
    parameters: presentationProjectListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("presentation.catalog.show"),
    parameters: presentationCatalogParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("presentation.workspace-directory.show"),
    parameters: presentationDirectoryParametersEffectSchema,
  }),
]);
export const presentationResultEffectSchema = Schema.Union([
  presentationSessionListResultEffectSchema,
  presentationProjectListResultEffectSchema,
  presentationCatalogResultEffectSchema,
  presentationDirectoryResultEffectSchema,
]);
