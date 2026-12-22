import type {
  BotConfirmationRequired,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";

import { requireOwnChild } from "./child.js";
import {
  type PersonProposal,
  roleDenied,
  sessionActorId,
  type SessionPrincipalServices,
} from "./services.js";

const PERSON_PROPOSALS = new Set([
  "pr.merge.preview",
  "session.fork.preview",
  "session.git.ship.preview",
  "session.switch.preview",
]);

export const isPersonProposal = (
  request: SessionControlRequest,
): request is PersonProposal => PERSON_PROPOSALS.has(request.method);

/** What the person confirms a stored proposal with: its item, digest and expiry. */
const proposalOf = ({ confirmation, preview }: BotConfirmationRequired) => ({
  by: confirmation.by,
  expiresAt: preview.expiresAt,
  itemId: confirmation.itemId,
  requestDigest: preview.requestDigest,
});

/** The preview with its proposal and the stored command ID, the one the change's receipt will carry. */
const proposalAnswer = (
  preview: LocalNodeSuccessResult,
  stored: BotConfirmationRequired,
) => {
  const { commandId } = stored.preview.input;
  return {
    ...preview,
    ...(typeof commandId === "string" ? { commandId } : {}),
    proposal: proposalOf(stored),
  };
};

/** What a ship proposal pins: the head, the tree, the texts and the target its preview read. */
const shipPins = (
  preview: Extract<
    LocalNodeSuccessResult,
    { readonly method: "session.git.ship.preview" }
  >,
) => {
  const { base, number } = preview.pullRequest;
  return {
    body: preview.body,
    draft: preview.draft,
    expectedHeadRevision: preview.headRevision,
    expectedTarget: {
      base,
      branch: preview.branch,
      ...(number === undefined ? {} : { pullRequest: number }),
      repository: preview.push.repository,
    },
    expectedTree: preview.tree,
    ...(preview.message === undefined ? {} : { message: preview.message }),
    title: preview.title,
  };
};

/**
 * The parameters a proposal stores: the request with what its preview read
 * pinned, so the person confirms the work the Session saw or nothing. A
 * fork pins its turn; a ship pins the head, the tree, the texts and the
 * target it previewed; a merge pins the head, the branches and the method.
 */
const pinnedParameters = (
  request: PersonProposal,
  preview: LocalNodeSuccessResult,
) => {
  if (preview.method === "session.fork.preview")
    return { ...request.parameters, turnId: preview.turnId };
  if (preview.method === "session.git.ship.preview")
    return { ...request.parameters, ...shipPins(preview) };
  if (preview.method === "pr.merge.preview")
    return {
      ...request.parameters,
      expectedBase: preview.base,
      expectedHead: preview.head,
      expectedHeadRevision: preview.headRevision,
      mergeMethod: preview.mergeMethod,
    };
  return request.parameters;
};

/**
 * Who a Session may propose for: a fork or switch of itself or its own
 * child, a ship of its own worktree, a merge of any pull request, since the
 * person reads and confirms each.
 */
const requireProposable = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: PersonProposal,
) => {
  if (request.method === "pr.merge.preview") return Effect.void;
  if (request.parameters.sessionId === principal.sessionId) return Effect.void;
  return request.method === "session.git.ship.preview"
    ? roleDenied(principal, "ships its own Session's worktree only.")
    : requireOwnChild(services, principal, request.parameters.sessionId);
};

/**
 * A change a Session proposes for its person: the Node previews it as the
 * person, pins what the preview read, and stores it for that person to
 * confirm from the inbox. Nothing runs; the answer is the preview with the
 * proposal that names the item.
 */
export const proposeForPerson = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: PersonProposal,
) =>
  requireProposable(services, principal, request).pipe(
    Effect.andThen(services.previewSuccessor(request)),
    Effect.flatMap((preview) =>
      services
        .propose({
          bot: { principalId: sessionActorId(principal), role: "session" },
          operation: request.method,
          parameters: pinnedParameters(request, preview),
        })
        .pipe(Effect.map((stored) => proposalAnswer(preview, stored))),
    ),
  );
