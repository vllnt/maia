import { Effect, Ref } from "effect";
import { describe, expect, it } from "vitest";

import {
  consumeInvocationAttachmentNativeLease,
  issueInvocationAttachmentLaunchAuthorization,
} from "./invocation-attachment-launch.js";

const owner = {
  commandId: "command_ic1_launch",
  kind: "codex-session",
  sessionId: "session_ic1_launch",
  workspaceId: "workspace_ic1_launch",
} as const;

describe("private IC1 process launch authorization", () => {
  it("consumes the exact unforgeable authorization once for its bound owner", async () => {
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const closes = yield* Ref.make(0);
        const authorization = issueInvocationAttachmentLaunchAuthorization({
          attachmentId: "attachment_ic1_launch",
          lease: {
            close: Ref.update(closes, (value) => value + 1),
            descriptor: 17,
          },
          owner,
        });
        const lease = yield* consumeInvocationAttachmentNativeLease(
          authorization,
          owner,
        );
        yield* lease.close;
        const replay = yield* Effect.result(
          consumeInvocationAttachmentNativeLease(authorization, owner),
        );
        return { authorization, closes: yield* Ref.get(closes), lease, replay };
      }),
    );
    expect(observed.lease.descriptor).toBe(17);
    expect(observed.closes).toBe(1);
    expect(observed.replay).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
    expect(JSON.stringify(observed.authorization)).not.toContain("descriptor");
  });

  it("rejects copied authorizations and spoofed owners without consuming", async () => {
    const authorization = issueInvocationAttachmentLaunchAuthorization({
      attachmentId: "attachment_ic1_spoof",
      lease: { close: Effect.void, descriptor: 19 },
      owner,
    });
    const copied = { ...authorization };
    const copiedResult = await Effect.runPromise(
      Effect.result(consumeInvocationAttachmentNativeLease(copied, owner)),
    );
    const spoofedResult = await Effect.runPromise(
      Effect.result(
        consumeInvocationAttachmentNativeLease(authorization, {
          ...owner,
          commandId: "command_spoofed",
        }),
      ),
    );
    expect(copiedResult).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
    expect(spoofedResult).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
    await expect(
      Effect.runPromise(
        consumeInvocationAttachmentNativeLease(authorization, owner),
      ),
    ).resolves.toMatchObject({ descriptor: 19 });
  });
});
