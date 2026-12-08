import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { containerIdentifierEffectSchema } from "../container/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  displayNameEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

export const PROJECT_LINK_SCHEMA_VERSION = "maia.project-link/v1";
export const PROJECT_LINK_AGGREGATE_TYPE = "project_link";
/** The most active links one Node holds for one Project, and so the most one list returns. */
export const MAX_PROJECT_LINKS = 64;
export const MAX_PROJECT_LINK_PATH_BYTES = 4096;

const utf8 = new TextEncoder();
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

/** A Project's ID as its Node minted it; the Node refuses any other form before it reads. */
export const projectLinkProjectIdEffectSchema = id.check(
  Schema.isPattern(/^project_[A-Za-z0-9_-]+$/u),
);
export const projectLinkIdEffectSchema = id.check(
  Schema.isPattern(/^link_[a-f0-9]{32}$/u),
);

/** A code host's name in lower case, with an optional port: `github.com`, `git.example.com:8443`. */
const hostName = Schema.String.check(
  Schema.isPattern(
    /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[1-9][0-9]{0,4})?$/u,
  ),
);

/** `owner/name`, or `group/subgroup/name` on a host that nests groups; no `.` or `..` segment. */
const repositoryPath = Schema.String.check(
  Schema.isBetweenLength(3, 1024),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)+$/u),
  Schema.makeFilter(
    (value) => value.split("/").every((part) => part !== "." && part !== ".."),
    { expected: "a repository path without . or .. segments" },
  ),
);

/**
 * An absolute folder path in normal form: one leading `/`, no empty, `.` or
 * `..` segment, no trailing `/`, and never the root itself.
 */
export const isProjectLinkFolderPath = (value: string): boolean =>
  value.length > 1 &&
  value.startsWith("/") &&
  utf8.encode(value).byteLength <= MAX_PROJECT_LINK_PATH_BYTES &&
  !hasControlCharacter(value) &&
  value
    .slice(1)
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");

const folderPath = Schema.String.check(
  Schema.makeFilter(isProjectLinkFolderPath, {
    expected:
      "an absolute folder path in normal form, other than the root, of up to 4096 bytes",
  }),
);

/**
 * What a link points at: a repository on a code host (D-348), or a folder on
 * the machine of the Node that holds the link.
 */
export const projectLinkTargetEffectSchema = Schema.Union([
  Schema.Struct({
    host: hostName,
    kind: Schema.Literal("repo"),
    repository: repositoryPath,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder"),
    label: Schema.optional(displayNameEffectSchema),
    path: folderPath,
  }),
]);

/**
 * One link a Node holds. `containerId` and `projectId` scope it: a list for
 * the same Project ID in another Workspace never returns it.
 */
export const projectLinkRecordEffectSchema = Schema.Struct({
  actorId: id,
  containerId: containerIdentifierEffectSchema,
  createdAt: recordedAtEffectSchema,
  linkId: projectLinkIdEffectSchema,
  projectId: projectLinkProjectIdEffectSchema,
  revision,
  schemaVersion: Schema.Literal(PROJECT_LINK_SCHEMA_VERSION),
  state: Schema.Literals(["active", "removed"]),
  target: projectLinkTargetEffectSchema,
  updatedAt: recordedAtEffectSchema,
});

const scope = {
  containerId: containerIdentifierEffectSchema,
  projectId: projectLinkProjectIdEffectSchema,
};

export const projectLinksListParametersEffectSchema = Schema.Struct(scope);

/** The Project's active links on this Node, oldest first. */
export const projectLinksListResultEffectSchema = Schema.Struct({
  ...scope,
  items: Schema.Array(projectLinkRecordEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_LINKS),
  ),
  method: Schema.Literal("project.links.list"),
}).check(
  Schema.makeFilter(
    (value) =>
      value.items.every(
        (item) =>
          item.state === "active" &&
          item.containerId === value.containerId &&
          item.projectId === value.projectId,
      ),
    { expected: "active links of the Project the list names" },
  ),
);

/** A change links a new target, or unlinks one link at its revision. */
export const projectLinkChangeEffectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("link"),
    target: projectLinkTargetEffectSchema,
  }),
  Schema.Struct({
    expectedRevision: revision,
    kind: Schema.Literal("unlink"),
    linkId: projectLinkIdEffectSchema,
  }),
]);

const change = {
  ...scope,
  change: projectLinkChangeEffectSchema,
  commandId: id,
};
const confirmation = { inputDigest: digest, proof };

export const projectLinksChangePreviewParametersEffectSchema =
  Schema.Struct(change);
export const projectLinksChangeConfirmParametersEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
});

/** The preview names the link an unlink ends, at its current revision. */
export const projectLinksChangePreviewResultEffectSchema = Schema.Struct({
  ...change,
  ...confirmation,
  actorId: id,
  current: Schema.optional(projectLinkRecordEffectSchema),
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal("project.links.change.preview"),
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.issuedAt) < Date.parse(value.expiresAt) &&
      (value.change.kind === "link"
        ? value.current === undefined
        : value.current?.linkId === value.change.linkId &&
          value.current.state === "active" &&
          value.current.containerId === value.containerId &&
          value.current.projectId === value.projectId &&
          value.current.revision === value.change.expectedRevision),
    { expected: "a forward-timed preview of the link a change names" },
  ),
);

export const projectLinksChangeConfirmResultEffectSchema = Schema.Struct({
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  kind: Schema.Literals(["link", "unlink"]),
  link: projectLinkRecordEffectSchema,
  method: Schema.Literal("project.links.change.confirm"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.actorId === value.actorId &&
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === PROJECT_LINK_AGGREGATE_TYPE &&
      value.receipt.target.id === value.link.linkId &&
      value.receipt.aggregateRevision === value.link.revision &&
      value.receipt.createdAt === value.link.updatedAt &&
      value.link.state === (value.kind === "link" ? "active" : "removed"),
    { expected: "a confirmed change bound to its link and receipt" },
  ),
);

export const projectLinksRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("project.links.list"),
    parameters: projectLinksListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.links.change.preview"),
    parameters: projectLinksChangePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.links.change.confirm"),
    parameters: projectLinksChangeConfirmParametersEffectSchema,
  }),
]);
export const projectLinksResultEffectSchema = Schema.Union([
  projectLinksListResultEffectSchema,
  projectLinksChangePreviewResultEffectSchema,
  projectLinksChangeConfirmResultEffectSchema,
]);
