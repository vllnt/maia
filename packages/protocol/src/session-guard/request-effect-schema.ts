import * as Schema from "effect/Schema";

import { BROWSER_NETWORK_SCOPES } from "../browser/index.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

export const SESSION_GUARD_SCHEMA_VERSION = "maia.session-guard/v1";

/**
 * What a Session may ask the Node with its own credential: a `worker` uses
 * its own leases and context; an `orchestrator` may also create child
 * Sessions in its Workspace, within the Project's guards.
 */
export const SESSION_ROLES = ["orchestrator", "worker"] as const;
export const sessionRoleEffectSchema = Schema.Literals(SESSION_ROLES);

/** Inclusive bounds of each guard; the Node never accepts a limit outside them. */
export const SESSION_GUARD_BOUNDS = {
  maxDepth: { maximum: 4, minimum: 1 },
  maxLeasesPerSession: { maximum: 64, minimum: 1 },
  maxLiveChildren: { maximum: 64, minimum: 1 },
  maxMessagesPerMinute: { maximum: 600, minimum: 1 },
} as const;

/**
 * Defaults of a Project that set none. A person's Session sits at depth 1, and
 * the default depth of 4 leaves the Node's spawn depth cap (3) to bound its
 * tree (D-480); a person lowers `maxDepth` to allow fewer levels.
 */
export const DEFAULT_SESSION_GUARD_LIMITS = {
  maxDepth: 4,
  maxLeasesPerSession: 8,
  maxLiveChildren: 8,
  maxMessagesPerMinute: 60,
} as const;

/**
 * What a non-person principal may do with a Project's pending approvals
 * (D-199): `none` nothing, `answer` answer questions, `decide` also approve
 * and deny. The coordinator defaults to `none`. An orchestrator has no grant:
 * it stays at D-186 (its children's questions). A person sets it with the
 * Project's guard.
 */
export const COORDINATOR_APPROVAL_GRANTS = [
  "none",
  "answer",
  "decide",
] as const;
export const DEFAULT_APPROVAL_GRANTS = { coordinator: "none" } as const;

export const approvalGrantsEffectSchema = Schema.Struct({
  coordinator: Schema.Literals(COORDINATOR_APPROVAL_GRANTS),
});
/** A change names the grants it moves; the others stay as they are. */
export const approvalGrantsChangeEffectSchema = Schema.Struct({
  coordinator: Schema.optional(approvalGrantsEffectSchema.fields.coordinator),
});

/**
 * What the Project's Session browsers may reach (BROWSER-1): `public`
 * addresses, the default, or also `private` ones (loopback, private,
 * link-local and unique-local ranges). A person sets it with the guard.
 */
export const DEFAULT_BROWSER_NETWORK = "public" as const;
export const browserNetworkEffectSchema = Schema.Literals(
  BROWSER_NETWORK_SCOPES,
);

const bounded = (bounds: {
  readonly maximum: number;
  readonly minimum: number;
}) => Schema.Int.check(Schema.isBetween(bounds));

export const sessionGuardLimitsEffectSchema = Schema.Struct({
  maxDepth: bounded(SESSION_GUARD_BOUNDS.maxDepth),
  maxLeasesPerSession: bounded(SESSION_GUARD_BOUNDS.maxLeasesPerSession),
  maxLiveChildren: bounded(SESSION_GUARD_BOUNDS.maxLiveChildren),
  maxMessagesPerMinute: bounded(SESSION_GUARD_BOUNDS.maxMessagesPerMinute),
});

/** Revision `0` is the defaults of a Project that never set its guards. */
export const projectGuardEffectSchema = Schema.Struct({
  approvalGrants: approvalGrantsEffectSchema,
  browserNetwork: browserNetworkEffectSchema,
  limits: sessionGuardLimitsEffectSchema,
  projectId: id,
  revision: aggregateRevisionEffectSchema,
  schemaVersion: Schema.Literal(SESSION_GUARD_SCHEMA_VERSION),
  source: Schema.Literals(["default", "project"]),
  updatedAt: Schema.optional(recordedAtEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.source === "default"
        ? value.revision === "0" && value.updatedAt === undefined
        : value.revision !== "0" && value.updatedAt !== undefined,
    {
      expected:
        "Project guards at revision 0 without updatedAt, or set guards with both",
    },
  ),
);

export const projectGuardShowParametersEffectSchema = Schema.Struct({
  projectId: id,
});

const change = {
  approvalGrants: Schema.optional(approvalGrantsChangeEffectSchema),
  /** Absent keeps the Project's current browser network. */
  browserNetwork: Schema.optional(browserNetworkEffectSchema),
  commandId: id,
  expectedRevision: aggregateRevisionEffectSchema,
  limits: sessionGuardLimitsEffectSchema,
  projectId: id,
};
const confirmation = {
  inputDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
};

/** A person previews new limits, then confirms the exact preview: raising a guard is consequential. */
export const projectGuardPreviewParametersEffectSchema = Schema.Struct(change);
export const projectGuardConfirmParametersEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
});

export const projectGuardRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("project.guard.show"),
    parameters: projectGuardShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.guard.preview"),
    parameters: projectGuardPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.guard.confirm"),
    parameters: projectGuardConfirmParametersEffectSchema,
  }),
]);

export const projectGuardConfirmationEffectFields = confirmation;
