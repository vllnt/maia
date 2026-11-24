import { createHash } from "node:crypto";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  PROJECT_KNOWLEDGE_PREVIEW_TTL_MS,
  PROJECT_KNOWLEDGE_UPLOAD_TTL_MS,
  type ProjectKnowledgeStoreContext,
} from "../stored/index.js";

type Confirmation = {
  readonly inputDigest: string;
  readonly proof: string;
  readonly validUntil: string;
};

type AddBinding = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly files: readonly {
    readonly bytes: number;
    readonly path: string;
    readonly sha256: string;
  }[];
  readonly projectId: string;
};

type RemoveBinding = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly paths: readonly string[];
  readonly projectId: string;
};

const hex = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** What an add preview binds: the actor, the exact command, Project, revision and manifest. */
export const addInputDigest = (actorId: string, binding: AddBinding): string =>
  `sha256:${hex([
    "maia.project-knowledge/input/v1",
    actorId,
    "project.knowledge.add.confirm",
    binding.commandId,
    binding.projectId,
    binding.expectedRevision,
    binding.files.map(({ bytes, path, sha256 }) => [path, bytes, sha256]),
  ])}`;

/** What a removal preview binds: the actor, the exact command, Project, revision and paths. */
export const removeInputDigest = (
  actorId: string,
  binding: RemoveBinding,
): string =>
  `sha256:${hex([
    "maia.project-knowledge/input/v1",
    actorId,
    "project.knowledge.remove.confirm",
    binding.commandId,
    binding.projectId,
    binding.expectedRevision,
    binding.paths,
  ])}`;

/**
 * The receipt identity of a change. `bound` is what the change carries beyond
 * its command ID: the commit names its Project, a removal its input digest.
 */
export const commandIdentity = (
  actorId: string,
  method: "project.knowledge.add.commit" | "project.knowledge.remove.confirm",
  command: { readonly bound: string; readonly commandId: string },
) => ({
  actorId,
  commandId: command.commandId,
  method,
  requestDigest: hex([
    "maia.project-knowledge/command/v1",
    actorId,
    method,
    command.commandId,
    command.bound,
  ]),
});

const proofBinding = (inputDigest: string, validUntil: string): string =>
  JSON.stringify(["maia.project-knowledge/proof/v1", inputDigest, validUntil]);

const afterNow = (now: string, milliseconds: number): string =>
  new Date(Date.parse(now) + milliseconds).toISOString();

/** The instant an upload confirmed at `now` stops taking chunks. */
export const uploadDeadline = (now: string): string =>
  afterNow(now, PROJECT_KNOWLEDGE_UPLOAD_TTL_MS);

/** The proof and expiry of a preview: the Node seals them and stores nothing. */
export const mintConfirmation = (
  context: ProjectKnowledgeStoreContext,
  inputDigest: string,
): Confirmation => {
  const validUntil = afterNow(context.now, PROJECT_KNOWLEDGE_PREVIEW_TTL_MS);
  return {
    inputDigest,
    proof: context.previewProofs.seal(proofBinding(inputDigest, validUntil)),
    validUntil,
  };
};

/**
 * A confirmation passes when its digest is the one the request earns, this
 * Node sealed its proof for that digest and expiry, and the expiry has not
 * come. Anything else is a conflict: the preview does not match, or it lapsed.
 */
export const requireConfirmation = (
  context: ProjectKnowledgeStoreContext,
  inputDigest: string,
  given: Confirmation,
): void => {
  if (
    given.inputDigest !== inputDigest ||
    !context.previewProofs.matches(
      proofBinding(given.inputDigest, given.validUntil),
      given.proof,
    ) ||
    Date.parse(context.now) >= Date.parse(given.validUntil)
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The knowledge confirmation no longer matches its preview or has expired.",
    );
};
