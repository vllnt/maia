import type {
  InvocationSessionAttachment,
  InvocationSessionAttachmentIssue,
} from "@maiaos/protocol/invocation-context-candidate";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import { invocationAttachmentProcessOwnerId } from "../runtime/process/resource/invocation-attachment-launch.js";

import {
  InvocationAttachmentChannel,
  type InvocationAttachmentStore,
} from "./attachment-channel.js";

const projection = (
  issue: InvocationSessionAttachmentIssue,
): InvocationSessionAttachment => ({
  allowedActions: issue.allowedActions,
  attachmentId: "attachment_channel_01",
  expiresAt: issue.expiresAt,
  issuedAt: "2026-08-20T00:00:00.000Z",
  processOwnerId: issue.processOwnerId,
  revision: "1",
  schemaVersion: "maia.invocation-context/v1",
  sessionId: issue.sessionId,
  state: "active",
  workspaceId: issue.workspaceId,
});

const makeStore = () => {
  let digest: string | undefined;
  let active: InvocationSessionAttachment | undefined;
  const store: InvocationAttachmentStore = {
    issue: (issue) => {
      digest = issue.credentialDigest;
      active = projection(issue);
      return Effect.succeed(active);
    },
    resolve: (credentialDigest) =>
      credentialDigest === digest && active?.state === "active"
        ? Effect.succeed(active)
        : Effect.fail(makeNodeRuntimeError("authentication_failed", "invalid")),
    revoke: (_attachmentId, _expectedRevision) => {
      if (active === undefined) return Effect.die("missing attachment");
      active = { ...active, revision: "2", state: "revoked" };
      return Effect.succeed(active);
    },
    verifyOwner: (processOwnerId) =>
      processOwnerId === issueOwnerId ||
      processOwnerId.startsWith("process_owner_")
        ? Effect.void
        : Effect.fail(
            makeNodeRuntimeError("authentication_failed", "invalid owner"),
          ),
  };
  return { digest: () => digest, store };
};

const issueOwner = {
  commandId: "command_attachment_channel",
  kind: "codex-session",
  sessionId: "session_01",
  workspaceId: "workspace_01",
} as const;
const issueInput = {
  allowedActions: ["context.show"],
  expiresAt: "2026-08-20T00:15:00.000Z",
  owner: issueOwner,
  sessionId: issueOwner.sessionId,
  workspaceId: issueOwner.workspaceId,
} as const;
const issueOwnerId = invocationAttachmentProcessOwnerId(issueOwner);

const runWithChannel = <TValue>(
  store: InvocationAttachmentStore,
  use: (
    channel: InvocationAttachmentChannel["Service"],
  ) => Effect.Effect<TValue, unknown>,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const channel = yield* InvocationAttachmentChannel;
      return yield* use(channel);
    }).pipe(Effect.provide(InvocationAttachmentChannel.layer(store))),
  );

describe("protected Session Invocation attachment channel", () => {
  it("generates credential material internally and resolves only the exact handle/owner", async () => {
    const fixture = makeStore();
    const result = await runWithChannel(fixture.store, (channel) =>
      Effect.gen(function* () {
        const issued = yield* channel.issue(issueInput);
        const resolved = yield* channel.resolve(issued.handle, issueOwnerId);
        return { issued, resolved };
      }),
    );
    expect(result.resolved).toEqual(result.issued.attachment);
    expect(fixture.digest()).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(JSON.stringify(result)).not.toContain(fixture.digest());
  });

  it("rejects a Session or Workspace that does not match the process owner", async () => {
    const fixture = makeStore();
    await runWithChannel(fixture.store, (channel) =>
      Effect.gen(function* () {
        const wrongSession = yield* Effect.result(
          channel.issue({
            ...issueInput,
            sessionId: "session_spoofed",
          }),
        );
        const wrongWorkspace = yield* Effect.result(
          channel.issue({
            ...issueInput,
            workspaceId: "workspace_spoofed",
          }),
        );
        expect(wrongSession).toMatchObject({
          _tag: "Failure",
          failure: { code: "authentication_failed" },
        });
        expect(wrongWorkspace).toMatchObject({
          _tag: "Failure",
          failure: { code: "authentication_failed" },
        });
        expect(fixture.digest()).toBeUndefined();
      }),
    );
  });

  it("denies default child use and permits only verified descendant inheritance", async () => {
    const fixture = makeStore();
    await runWithChannel(fixture.store, (channel) =>
      Effect.gen(function* () {
        const issued = yield* channel.issue(issueInput);
        const childDenied = yield* Effect.result(
          channel.resolve(issued.handle, "process_owner_child"),
        );
        expect(childDenied._tag).toBe("Failure");
        const inherited = yield* channel.inherit({
          descendantOwnerId: "process_owner_child",
          handle: issued.handle,
          parentOwnerId: issueOwnerId,
          verifyInheritance: Effect.void,
        });
        const child = yield* channel.resolve(inherited, "process_owner_child");
        expect(child).toMatchObject({ sessionId: issueInput.sessionId });
        const refused = yield* Effect.result(
          channel.inherit({
            descendantOwnerId: "process_owner_other",
            handle: issued.handle,
            parentOwnerId: issueOwnerId,
            verifyInheritance: Effect.fail(
              makeNodeRuntimeError("authentication_failed", "not registered"),
            ),
          }),
        );
        expect(refused._tag).toBe("Failure");
        const credential = yield* channel.consumeLaunch(
          inherited,
          "process_owner_child",
        );
        expect(credential.byteLength).toBe(32);
        credential.fill(0);
        const replay = yield* Effect.result(
          channel.consumeLaunch(inherited, "process_owner_child"),
        );
        expect(replay._tag).toBe("Failure");
      }),
    );
  });

  it("rejects locator copies, spoofed owners, and revoked authority", async () => {
    const fixture = makeStore();
    await runWithChannel(fixture.store, (channel) =>
      Effect.gen(function* () {
        const issued = yield* channel.issue(issueInput);
        const copied = { locator: issued.handle.locator };
        const copyFailure = yield* Effect.result(
          channel.resolve(copied, issueOwnerId),
        );
        const ownerFailure = yield* Effect.result(
          channel.resolve(issued.handle, "process_owner_spoofed"),
        );
        expect(copyFailure._tag).toBe("Failure");
        expect(ownerFailure._tag).toBe("Failure");
        yield* channel.revoke(issued.attachment.attachmentId, "1");
        const revoked = yield* Effect.result(
          channel.resolve(issued.handle, issueOwnerId),
        );
        expect(revoked._tag).toBe("Failure");
      }),
    );
  });
});
