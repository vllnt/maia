import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
} from "../envelope/effect-schema.js";
import {
  pageSizeEffectSchema,
  sessionListParametersEffectSchema,
  sessionListResultEffectSchema,
  sessionObservationEffectSchema,
  sessionObserveResultEffectSchema,
} from "../session/effect-schema.js";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "./catalog/index.js";

const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9][0-9]*$/u),
);
const scope = {
  containerId: protocolIdentifierEffectSchema.check(
    Schema.isPattern(/^container_[A-Za-z0-9_-]+$/u),
  ),
  containerRevision: revision,
  projectId: protocolIdentifierEffectSchema,
  projectRevision: revision,
};
const target = Schema.Struct({
  ...scope,
  membershipCursor: Schema.optional(protocolIdentifierEffectSchema),
});
const binding = {
  catalogDigest: Schema.Literal(PRESENTATION_CATALOG_DIGEST),
  catalogVersion: Schema.Literal(PRESENTATION_CATALOG_VERSION),
  generation: Schema.Int.check(
    Schema.isBetween({ maximum: 2_147_483_647, minimum: 0 }),
  ),
  target,
  viewId: protocolIdentifierEffectSchema,
};
const key = Schema.String.check(
  Schema.isPattern(/^(sessions|session_[0-9]{1,3})$/u),
);
const element = Schema.Union([
  Schema.Struct({
    children: Schema.Array(key).check(Schema.isMaxLength(100)),
    props: Schema.Struct(scope),
    type: Schema.Literal("SessionList"),
  }),
  Schema.Struct({
    children: Schema.Tuple([]),
    props: Schema.Struct({
      revision,
      sessionId: protocolIdentifierEffectSchema,
    }),
    type: Schema.Literal("SessionReference"),
  }),
]);
export const presentationSessionSpecEffectSchema = Schema.Struct({
  elements: Schema.Record(Schema.String, element),
  root: Schema.Literal("sessions"),
}).check(
  Schema.makeFilter((value) => {
    const root = value.elements.sessions;
    return (
      root?.type === "SessionList" &&
      Object.keys(value.elements).length === root.children.length + 1 &&
      root.children.every(
        (child, index) =>
          child === `session_${String(index)}` &&
          value.elements[child]?.type === "SessionReference",
      )
    );
  }),
);
/**
 * Live runtime state of the listed Sessions, index-aligned with the page. A
 * Session without a live runtime carries no runtime field; the spec never
 * carries this state.
 */
const runtimeObservations = Schema.Struct({
  items: Schema.Array(sessionObservationEffectSchema).check(
    Schema.isMaxLength(100),
  ),
  observedAt: sessionObserveResultEffectSchema.fields.observedAt,
  stallAfterSeconds: sessionObserveResultEffectSchema.fields.stallAfterSeconds,
});
export const presentationSessionListParametersEffectSchema = Schema.Struct({
  ...binding,
  // A view bounds its rows, so its page always names a size.
  page: Schema.Struct({
    ...sessionListParametersEffectSchema.fields,
    limit: pageSizeEffectSchema,
  }),
}).check(
  Schema.makeFilter(
    (value) =>
      value.page.projectId === value.target.projectId &&
      value.page.attention === undefined &&
      value.page.states === undefined,
  ),
);
export const presentationSessionListResultEffectSchema = Schema.Struct({
  ...binding,
  authority: Schema.Literal("operator-local"),
  method: Schema.Literal("presentation.session-list.show"),
  nodeInstanceId: protocolIdentifierEffectSchema,
  observations: runtimeObservations,
  releaseQualified: Schema.Literal(false),
  resources: sessionListResultEffectSchema,
  spec: presentationSessionSpecEffectSchema,
}).check(
  Schema.makeFilter((value) => {
    const root = value.spec.elements.sessions;
    if (
      root?.type !== "SessionList" ||
      root.props.containerId !== value.target.containerId ||
      root.props.containerRevision !== value.target.containerRevision ||
      root.props.projectId !== value.target.projectId ||
      root.props.projectRevision !== value.target.projectRevision ||
      root.children.length !== value.resources.items.length ||
      new Set(value.resources.items.map((item) => item.id)).size !==
        value.resources.items.length
    )
      return false;
    return value.resources.items.every((resource, index) => {
      const item = value.spec.elements[`session_${String(index)}`];
      return (
        resource.projectId === value.target.projectId &&
        item?.type === "SessionReference" &&
        item.props.sessionId === resource.id &&
        item.props.revision === resource.revision
      );
    });
  }),
  Schema.makeFilter(
    (value) =>
      value.observations.items.length === value.resources.items.length &&
      value.observations.items.every(
        (observation, index) =>
          observation.sessionId === value.resources.items[index]?.id,
      ),
  ),
  Schema.makeFilter(
    (value) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= 131_072,
  ),
);
