import { randomBytes } from "node:crypto";

import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  adapterLayer,
  collectText,
  noSignal,
  request,
  supportsDarwinHost,
} from "./darwin-native-host.integration-support.js";
import { issueInvocationAttachmentLaunchAuthorization } from "./invocation-attachment-launch.js";
import { openInvocationAttachmentNativeLease } from "./invocation-attachment-native-lease.js";
import { NativeProcessHostAdapter } from "./native-host-adapter.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;
const attachmentProof = (credential: Uint8Array): string =>
  `32:${String(credential.reduce((sum, byte) => sum + byte, 0))}:closed\n`;

const launchAttached = (credential: Uint8Array, treeId: string) =>
  NativeProcessHostAdapter.use((adapter) =>
    Effect.gen(function* () {
      const launchRequest = request(["attachment-read"]);
      const lease = yield* openInvocationAttachmentNativeLease(credential);
      const process_ = yield* adapter.launch({
        authorization: {
          invocationAttachment: issueInvocationAttachmentLaunchAuthorization({
            attachmentId: `attachment_ic1_${treeId}`,
            lease,
            owner: launchRequest.owner,
          }),
        },
        registerPrepared: () => Effect.succeed({ treeId }),
        request: launchRequest,
        targetTriple: "darwin-arm64",
      });
      const stdout = yield* collectText(process_.standardOutput).pipe(
        Effect.forkChild,
      );
      return {
        cleanup: yield* process_.cleanup,
        exit: yield* process_.exit,
        stdout: yield* Fiber.join(stdout),
      };
    }),
  );

describeDarwin("Darwin IC1 inherited target handle", () => {
  it("carries exact bytes without frame, argv, environment, or output exposure", async () => {
    const credential = randomBytes(32);
    const hex = credential.toString("hex");
    const launchRequest = request(["attachment-read"]);
    const result = await Effect.runPromise(
      Effect.scoped(
        launchAttached(credential, "darwin_native_attachment"),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(result).toEqual({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: attachmentProof(credential),
    });
    expect(result.stdout).not.toContain(hex);
    expect(JSON.stringify(launchRequest.arguments_)).not.toContain(hex);
    expect(JSON.stringify(launchRequest.environment)).not.toContain(hex);
  });

  it("denies argv/environment spoofing, copied authorizations, and replay", async () => {
    const credential = randomBytes(32);
    const hex = credential.toString("hex");
    const owner = request(["attachment-read"]).owner;
    const spoofed = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const process_ = yield* adapter.launch({
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_attachment_spoof" }),
              request: request(["attachment-read", hex], {
                environment: { ["MAIA_FAKE_ATTACHMENT"]: hex },
              }),
              targetTriple: "darwin-arm64",
            });
            const stdout = yield* collectText(process_.standardOutput).pipe(
              Effect.forkChild,
            );
            return {
              exit: yield* process_.exit,
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(spoofed.exit).not.toMatchObject({ code: 0, state: "exited" });
    expect(spoofed.stdout).not.toBe(`${hex}\n`);
    const copied = await Effect.runPromise(
      Effect.scoped(
        NativeProcessHostAdapter.use((adapter) =>
          Effect.gen(function* () {
            const lease =
              yield* openInvocationAttachmentNativeLease(credential);
            const authorization = {
              invocationAttachment:
                issueInvocationAttachmentLaunchAuthorization({
                  attachmentId: "attachment_ic1_copy",
                  lease,
                  owner,
                }),
            };
            const first = yield* adapter.launch({
              authorization,
              registerPrepared: () =>
                Effect.succeed({ treeId: "darwin_native_attachment_first" }),
              request: request(["attachment-read"]),
              targetTriple: "darwin-arm64",
            });
            const stdout = yield* collectText(first.standardOutput).pipe(
              Effect.forkChild,
            );
            const replay = yield* Effect.result(
              adapter.launch({
                authorization: {
                  invocationAttachment: {
                    ...authorization.invocationAttachment,
                  },
                },
                registerPrepared: () =>
                  Effect.succeed({
                    treeId: "darwin_native_attachment_replay",
                  }),
                request: request(["attachment-read"]),
                targetTriple: "darwin-arm64",
              }),
            );
            return {
              exit: yield* first.exit,
              replay,
              stdout: yield* Fiber.join(stdout),
            };
          }),
        ),
      ).pipe(Effect.provide(adapterLayer())),
    );
    expect(copied).toMatchObject({
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: attachmentProof(credential),
    });
    expect(copied.replay).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
  });

  it("delivers a new credential after helper restart", async () => {
    const first = randomBytes(32);
    const second = randomBytes(32);
    const restarted = await Effect.runPromise(
      Effect.gen(function* () {
        const one = yield* Effect.scoped(
          launchAttached(first, "darwin_native_attachment_restart_1"),
        );
        const two = yield* Effect.scoped(
          launchAttached(second, "darwin_native_attachment_restart_2"),
        );
        return { one, two };
      }).pipe(Effect.provide(adapterLayer())),
    );
    expect(restarted.one).toEqual({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: attachmentProof(first),
    });
    expect(restarted.two).toEqual({
      cleanup: { proof: "cooperative_group_complete", state: "clean" },
      exit: { code: 0, signal: noSignal, state: "exited" },
      stdout: attachmentProof(second),
    });
  });
});
