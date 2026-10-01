import { createHash, randomBytes, randomUUID } from "node:crypto";

import type {
  InvocationSessionAttachment,
  InvocationSessionAttachmentIssue,
} from "@maiaos/protocol/invocation-context-candidate";
import { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "@maiaos/protocol/invocation-context-candidate";
import { Context, Effect, Layer } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import type { ProcessResourceOwner } from "../runtime/process/resource/contract.js";
import { invocationAttachmentProcessOwnerId } from "../runtime/process/resource/invocation-attachment-launch.js";

type HandleAuthority = {
  readonly attachmentOwnerId: string;
  readonly credential: Uint8Array;
  readonly processOwnerId: string;
};

const handles = new WeakMap<object, HandleAuthority>();

export type InvocationAttachmentHandle = {
  readonly locator: string;
};

export type InvocationAttachmentStore = {
  readonly issue: (
    issue: InvocationSessionAttachmentIssue,
  ) => Effect.Effect<InvocationSessionAttachment, NodeRuntimeError>;
  readonly resolve: (
    credentialDigest: string,
  ) => Effect.Effect<InvocationSessionAttachment, NodeRuntimeError>;
  readonly revoke: (
    attachmentId: string,
    expectedRevision: string,
  ) => Effect.Effect<InvocationSessionAttachment, NodeRuntimeError>;
  readonly verifyOwner: (
    processOwnerId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type IssueProtectedSessionAttachment = Omit<
  InvocationSessionAttachmentIssue,
  "credentialDigest" | "processOwnerId"
> & {
  readonly owner: ProcessResourceOwner & {
    readonly kind: "codex-session" | "pi-rpc-session";
    readonly sessionId: string;
    readonly workspaceId: string;
  };
};

export type ProtectedSessionAttachment = {
  readonly attachment: InvocationSessionAttachment;
  readonly handle: InvocationAttachmentHandle;
};

const digestCredential = (credential: Uint8Array): string =>
  `sha256:${createHash("sha256").update(credential).digest("hex")}`;

const makeHandle = (authority: HandleAuthority): InvocationAttachmentHandle => {
  const handle = Object.freeze({
    locator: `attachment-handle-${randomUUID().replaceAll("-", "")}`,
  });
  handles.set(handle, authority);
  return handle;
};

const authorityForHandle = (
  handle: InvocationAttachmentHandle,
): HandleAuthority => {
  const authority = handles.get(handle);
  if (authority !== undefined) return authority;
  throw makeNodeRuntimeError(
    "authentication_failed",
    "The protected Invocation attachment handle is invalid.",
  );
};

const verifyIssueBinding = (
  input: IssueProtectedSessionAttachment,
): Effect.Effect<void, NodeRuntimeError> =>
  (input.owner.kind === "codex-session" ||
    input.owner.kind === "pi-rpc-session") &&
  input.owner.sessionId === input.sessionId &&
  input.owner.workspaceId === input.workspaceId
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "The Invocation attachment owner does not match its Session and Workspace.",
        ),
      );

const issueProtected = Effect.fn("InvocationAttachment.issue")(function* (
  store: InvocationAttachmentStore,
  input: IssueProtectedSessionAttachment,
) {
  yield* verifyIssueBinding(input);
  const processOwnerId = invocationAttachmentProcessOwnerId(input.owner);
  yield* store.verifyOwner(processOwnerId);
  const credential = randomBytes(INVOCATION_ATTACHMENT_CREDENTIAL_BYTES);
  const attachment = yield* store.issue({
    allowedActions: input.allowedActions,
    credentialDigest: digestCredential(credential),
    expiresAt: input.expiresAt,
    processOwnerId,
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
  });
  return {
    attachment,
    handle: makeHandle({
      attachmentOwnerId: attachment.processOwnerId,
      credential,
      processOwnerId: attachment.processOwnerId,
    }),
  };
});

const requireHandleAuthority = (
  handle: InvocationAttachmentHandle,
): Effect.Effect<HandleAuthority, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "authentication_failed",
        "The protected Invocation attachment handle is invalid.",
      ),
    try: () => authorityForHandle(handle),
  });

const resolveProtected = Effect.fn("InvocationAttachment.resolve")(function* (
  store: InvocationAttachmentStore,
  handle: InvocationAttachmentHandle,
  processOwnerId: string,
) {
  const authority = yield* requireHandleAuthority(handle);
  yield* store.verifyOwner(processOwnerId);
  const attachment = yield* store.resolve(
    digestCredential(authority.credential),
  );
  if (
    authority.processOwnerId === processOwnerId &&
    authority.attachmentOwnerId === attachment.processOwnerId
  ) {
    return attachment;
  }
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "authentication_failed",
      "The Invocation attachment process owner is invalid.",
    ),
  );
});

const consumeLaunchProtected = Effect.fn("InvocationAttachment.consumeLaunch")(
  function* (
    store: InvocationAttachmentStore,
    handle: InvocationAttachmentHandle,
    processOwnerId: string,
  ) {
    const authority = yield* requireHandleAuthority(handle);
    if (authority.processOwnerId !== processOwnerId) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "The Invocation attachment process owner is invalid.",
        ),
      );
    }
    yield* store.verifyOwner(processOwnerId);
    yield* store.resolve(digestCredential(authority.credential));
    const credential = Uint8Array.from(authority.credential);
    authority.credential.fill(0);
    handles.delete(handle);
    return credential;
  },
);

export type InheritProtectedAttachment = {
  readonly descendantOwnerId: string;
  readonly handle: InvocationAttachmentHandle;
  readonly parentOwnerId: string;
  readonly verifyInheritance: Effect.Effect<void, NodeRuntimeError>;
};

const inheritProtected = Effect.fn("InvocationAttachment.inherit")(function* (
  input: InheritProtectedAttachment,
) {
  const authority = authorityForHandle(input.handle);
  if (authority.processOwnerId !== input.parentOwnerId) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "authentication_failed",
        "The parent Invocation attachment owner is invalid.",
      ),
    );
  }
  yield* input.verifyInheritance;
  return makeHandle({
    ...authority,
    processOwnerId: input.descendantOwnerId,
  });
});

export class InvocationAttachmentChannel extends Context.Service<
  InvocationAttachmentChannel,
  {
    readonly consumeLaunch: (
      handle: InvocationAttachmentHandle,
      processOwnerId: string,
    ) => Effect.Effect<Uint8Array, NodeRuntimeError>;
    readonly inherit: (
      input: InheritProtectedAttachment,
    ) => Effect.Effect<InvocationAttachmentHandle, NodeRuntimeError>;
    readonly issue: (
      input: IssueProtectedSessionAttachment,
    ) => Effect.Effect<ProtectedSessionAttachment, NodeRuntimeError>;
    readonly resolve: (
      handle: InvocationAttachmentHandle,
      processOwnerId: string,
    ) => Effect.Effect<InvocationSessionAttachment, NodeRuntimeError>;
    readonly revoke: (
      attachmentId: string,
      expectedRevision: string,
    ) => Effect.Effect<InvocationSessionAttachment, NodeRuntimeError>;
  }
>()("@maiaos/node/invocation-context/InvocationAttachmentChannel") {
  static readonly layer = (store: InvocationAttachmentStore) =>
    Layer.succeed(
      InvocationAttachmentChannel,
      InvocationAttachmentChannel.of({
        consumeLaunch: (handle, processOwnerId) =>
          consumeLaunchProtected(store, handle, processOwnerId),
        inherit: (input) => inheritProtected(input),
        issue: (input) => issueProtected(store, input),
        resolve: (handle, processOwnerId) =>
          resolveProtected(store, handle, processOwnerId),
        revoke: (attachmentId, expectedRevision) =>
          store.revoke(attachmentId, expectedRevision),
      }),
    );
}
