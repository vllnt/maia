import type { PassThrough } from "node:stream";

import { it } from "@effect/vitest";
import {
  type TeamWorkspaceBootstrapApplyParameters,
  type TeamWorkspaceBootstrapPreviewResult,
  teamWorkspaceBootstrapPreviewResultSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import { executeTeamWorkspaceRequest } from "./application.js";
import type { ConfirmationRecord } from "./binding.js";
import { BOOTSTRAP_CONFIRMATION_SETTLE_MILLISECONDS } from "./policy.js";
import {
  COMMITTED_COUNTS,
  EMPTY_COUNTS,
  openBootstrapDatabase,
  writeCounts,
} from "./testing/bootstrap-database.js";
import {
  applyParametersFor,
  channelClosed,
  codeOf,
  confirmationFor,
  EPOCH,
  previewParameters,
  sendConfirmation,
  startBootstrapService,
} from "./testing/bootstrap-service.js";

const OTHER_DIGEST = `sha256:${"c".repeat(64)}`;

type ApplyOverride = Partial<TeamWorkspaceBootstrapApplyParameters>;
type ConfirmationOverride = Partial<ConfirmationRecord>;

const MISMATCHED_APPLIES: readonly (readonly [string, ApplyOverride])[] = [
  ["another preview", { previewId: "preview_other" }],
  ["another digest", { inputDigest: OTHER_DIGEST }],
  ["another command", { commandId: "command_other" }],
  ["another owner name", { ownerDisplayName: "Grace Hopper" }],
  ["another workspace name", { workspaceName: "Other Workspace" }],
];

const CONCURRENT_APPLIES = [1, 2, 3, 4, 5];

const answerOrPending = (effect: Effect.Effect<unknown, NodeRuntimeError>) =>
  Effect.gen(function* () {
    const answered = yield* Deferred.make<string>();
    yield* Effect.forkChild(
      codeOf(effect).pipe(
        Effect.flatMap((code) => Deferred.succeed(answered, code)),
      ),
      { startImmediately: true },
    );
    yield* Effect.yieldNow;
    return (yield* Deferred.isDone(answered))
      ? yield* Deferred.await(answered)
      : "pending";
  });

const ALTERED_REPLAYS: readonly ApplyOverride[] = [
  { ownerDisplayName: "Grace Hopper" },
  { workspaceName: "Other Workspace" },
  { previewId: "preview_other" },
];

const MISMATCHED_CONFIRMATIONS: readonly (readonly [
  string,
  ConfirmationOverride,
])[] = [
  ["another preview", { previewId: "preview_other" }],
  ["another digest", { inputDigest: OTHER_DIGEST }],
  ["another command", { commandId: "command_other" }],
  ["another Node epoch", { nodeEpoch: "epoch_other" }],
];

const BROKEN_CHANNELS: readonly (readonly [
  string,
  (channel: PassThrough, preview: TeamWorkspaceBootstrapPreviewResult) => void,
])[] = [
  [
    "closes without a record",
    (channel) => {
      channel.end();
    },
  ],
  [
    "carries a second frame",
    (channel, preview) => {
      const frame = JSON.stringify(confirmationFor(preview));
      channel.end(`${frame}${frame}`);
    },
  ],
  [
    "carries trailing data",
    (channel, preview) => {
      channel.end(`${JSON.stringify(confirmationFor(preview))}\n`);
    },
  ],
  [
    "is destroyed by the launcher",
    (channel) => {
      channel.destroy();
    },
  ],
];

const ARRIVAL_ORDERS = [
  ["the pending intent first", false],
  ["the other intent first", true],
] as const;

const expectDisposed = (channel: { closed: boolean; destroyed: boolean }) => {
  expect(channel.destroyed).toBe(true);
  expect(channel.closed).toBe(true);
};

describe("first-owner bootstrap preview", () => {
  it.effect("writes nothing durable and binds a two-minute preview", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();

      const preview = yield* node.service.preview(previewParameters);

      expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
      expect(node.calls.commit).toBe(0);
      expect(node.authority.captures).toBe(1);
      expect(preview).toMatchObject({
        authoritySource: "local-os-profile-owner",
        commandId: "command_service",
        expectedBootstrapRevision: "0",
        nodeEpoch: "epoch_service",
        releaseQualified: false,
        role: "owner",
      });
      expect(Date.parse(preview.expiresAt) - Date.parse(preview.issuedAt)).toBe(
        120_000,
      );
      expect(
        new Set([
          preview.clientId,
          preview.deviceId,
          preview.nodeId,
          preview.previewId,
          preview.teamWorkspaceId,
          preview.userId,
        ]).size,
      ).toBe(6);
    }),
  );

  it.effect("replaces the pending preview with the newest one", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();
      const first = yield* node.service.preview(previewParameters);
      const second = yield* node.service.preview(previewParameters);
      sendConfirmation(node.channel, confirmationFor(second));

      expect(first.previewId).not.toBe(second.previewId);
      expect(yield* codeOf(node.service.apply(applyParametersFor(first)))).toBe(
        "bootstrap_binding_mismatch",
      );
      expect(
        (yield* node.service.apply(applyParametersFor(second))).delivery,
      ).toBe("new");
    }),
  );
});

describe("first-owner bootstrap apply", () => {
  it.effect(
    "commits an apply that follows the confirmation at once, then disposes",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview));

        const result = yield* node.service.apply(applyParametersFor(preview));

        expect(result).toMatchObject({
          bootstrapRevision: "1",
          delivery: "new",
          nodeId: preview.nodeId,
          receipt: {
            actorId: preview.userId,
            aggregateRevision: "1",
            method: "team-workspace.bootstrap.apply",
            target: { id: preview.nodeId, type: "control-node-bootstrap" },
          },
          teamWorkspaceId: preview.teamWorkspaceId,
          userId: preview.userId,
        });
        expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
        expect(node.calls.commit).toBe(1);
        expect(node.authority.verifies).toBe(1);
        expectDisposed(node.channel);
      }),
  );

  it.effect("recovers the same receipt when the caller retries", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();
      const preview = yield* node.service.preview(previewParameters);
      sendConfirmation(node.channel, confirmationFor(preview));
      const parameters = applyParametersFor(preview);
      const first = yield* node.service.apply(parameters);

      const retry = yield* node.service.apply(parameters);

      expect(retry).toEqual({ ...first, delivery: "duplicate" });
      expect(node.calls.commit).toBe(1);
      expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
    }),
  );

  it.effect(
    "keeps the confirmation when storage fails, then commits on retry",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview));
        node.database.exec(
          `CREATE TRIGGER injected_failure BEFORE INSERT ON domain_events
         BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
        );
        const parameters = applyParametersFor(preview);

        expect(yield* codeOf(node.service.apply(parameters))).toBe(
          "storage_failed",
        );
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);

        node.database.exec("DROP TRIGGER injected_failure");
        expect((yield* node.service.apply(parameters)).delivery).toBe("new");
        expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
      }),
  );
});

describe("bootstrap takeover protection", () => {
  it.effect(
    "refuses a second owner after success and never reopens the channel",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview));
        yield* node.service.apply(applyParametersFor(preview));

        expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
          "bootstrap_already_completed",
        );
        expect(
          yield* codeOf(
            node.service.apply({
              ...applyParametersFor(preview),
              commandId: "command_other",
            }),
          ),
        ).toBe("bootstrap_already_completed");
        expect(node.opened.count).toBe(1);
        expect(node.calls.commit).toBe(1);
        expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
      }),
  );

  it.effect("stays owned across a restart and still recovers the receipt", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      const first = yield* startBootstrapService({ database });
      const preview = yield* first.service.preview(previewParameters);
      sendConfirmation(first.channel, confirmationFor(preview));
      const parameters = applyParametersFor(preview);
      const committed = yield* first.service.apply(parameters);

      const restarted = yield* startBootstrapService({ database });

      expect(restarted.opened.count).toBe(0);
      expect(yield* codeOf(restarted.service.preview(previewParameters))).toBe(
        "bootstrap_already_completed",
      );
      expect(yield* restarted.service.apply(parameters)).toEqual({
        ...committed,
        delivery: "duplicate",
      });
      expect(
        yield* codeOf(
          restarted.service.apply({
            ...parameters,
            inputDigest: `sha256:${"b".repeat(64)}`,
          }),
        ),
      ).toBe("idempotency_conflict");
      expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
    }),
  );

  it.effect(
    "refuses to acknowledge an altered request after success and after a restart",
    () =>
      Effect.gen(function* () {
        const database = openBootstrapDatabase();
        const first = yield* startBootstrapService({ database });
        const preview = yield* first.service.preview(previewParameters);
        sendConfirmation(first.channel, confirmationFor(preview));
        const parameters = applyParametersFor(preview);
        yield* first.service.apply(parameters);
        const restarted = yield* startBootstrapService({ database });
        const codesOn = (service: typeof first.service) =>
          Effect.forEach(ALTERED_REPLAYS, (change) =>
            codeOf(service.apply({ ...parameters, ...change })),
          );

        expect(yield* codesOn(first.service)).toEqual(
          ALTERED_REPLAYS.map(() => "bootstrap_binding_mismatch"),
        );
        expect(yield* codesOn(restarted.service)).toEqual(
          ALTERED_REPLAYS.map(() => "bootstrap_binding_mismatch"),
        );
        expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
      }),
  );

  it.effect("fails closed on partial ownership evidence", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      database.exec(
        `INSERT INTO team_users(user_id, display_name, state, revision,
           created_at, updated_at)
         VALUES ('user_x', 'Stray', 'active', 1,
           '2026-10-23T09:00:00.000Z', '2026-10-23T09:00:00.000Z')`,
      );
      const node = yield* startBootstrapService({ database });

      expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
        "bootstrap_integrity_failed",
      );
      expect(node.opened.count).toBe(0);
      expect(node.calls.commit).toBe(0);
    }),
  );
});

describe("bearer-only requests", () => {
  it.effect(
    "cannot preview or apply on a Node without the inherited channel",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService({ withoutChannel: true });

        expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
          "bootstrap_channel_invalid",
        );
        expect(
          yield* codeOf(
            node.service.apply({
              ...previewParameters,
              inputDigest: `sha256:${"a".repeat(64)}`,
              previewId: "preview_forged",
            }),
          ),
        ).toBe("bootstrap_channel_invalid");
        expect(node.calls.commit).toBe(0);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
      }),
  );

  it.effect(
    "cannot apply without the unread confirmation, and loses nothing",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        const parameters = applyParametersFor(preview);
        const denied = yield* Effect.forkChild(
          codeOf(node.service.apply(parameters)),
          { startImmediately: true },
        );

        yield* TestClock.adjust(BOOTSTRAP_CONFIRMATION_SETTLE_MILLISECONDS);

        expect(yield* Fiber.join(denied)).toBe(
          "bootstrap_confirmation_required",
        );
        expect(node.calls.commit).toBe(0);
        expect(node.authority.verifies).toBe(0);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);

        sendConfirmation(node.channel, confirmationFor(preview));
        expect((yield* node.service.apply(parameters)).delivery).toBe("new");
      }),
  );

  it.effect("answers the missing service with a typed error", () =>
    Effect.gen(function* () {
      expect(
        yield* codeOf(
          executeTeamWorkspaceRequest(undefined, {
            method: "team-workspace.bootstrap.preview",
            parameters: previewParameters,
          }),
        ),
      ).toBe("bootstrap_authority_unavailable");
    }),
  );

  it.effect("routes both methods to the service", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();

      const preview = teamWorkspaceBootstrapPreviewResultSchema.parse(
        yield* executeTeamWorkspaceRequest(node.service, {
          method: "team-workspace.bootstrap.preview",
          parameters: previewParameters,
        }),
      );
      sendConfirmation(node.channel, confirmationFor(preview));
      const applied = yield* executeTeamWorkspaceRequest(node.service, {
        method: "team-workspace.bootstrap.apply",
        parameters: applyParametersFor(preview),
      });

      expect(applied).toMatchObject({
        delivery: "new",
        userId: preview.userId,
      });
    }),
  );
});

describe("bootstrap binding", () => {
  MISMATCHED_APPLIES.forEach(([label, overrides]) => {
    it.effect(
      `refuses an apply naming ${label} and keeps the confirmation`,
      () =>
        Effect.gen(function* () {
          const node = yield* startBootstrapService();
          const preview = yield* node.service.preview(previewParameters);
          sendConfirmation(node.channel, confirmationFor(preview));
          const parameters = applyParametersFor(preview);

          expect(
            yield* codeOf(node.service.apply({ ...parameters, ...overrides })),
          ).toBe("bootstrap_binding_mismatch");
          expect(node.calls.commit).toBe(0);
          expect(node.authority.verifies).toBe(0);
          expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);

          expect((yield* node.service.apply(parameters)).delivery).toBe("new");
        }),
    );
  });

  MISMATCHED_CONFIRMATIONS.forEach(([label, overrides]) => {
    it.effect(`refuses a confirmation naming ${label}`, () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview, overrides));

        expect(
          yield* codeOf(node.service.apply(applyParametersFor(preview))),
        ).toBe("bootstrap_binding_mismatch");
        expect(node.calls.commit).toBe(0);
        expect(node.authority.verifies).toBe(0);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
      }),
    );
  });

  it.effect("refuses an apply when no preview is pending", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();
      sendConfirmation(node.channel, {
        commandId: previewParameters.commandId,
        inputDigest: OTHER_DIGEST,
        nodeEpoch: EPOCH,
        previewId: "preview_forged",
      });

      expect(
        yield* codeOf(
          node.service.apply({
            ...previewParameters,
            inputDigest: OTHER_DIGEST,
            previewId: "preview_forged",
          }),
        ),
      ).toBe("bootstrap_binding_mismatch");
      expect(node.calls.commit).toBe(0);
      expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
    }),
  );

  it.effect("drops the pending preview when the Node restarts", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      const first = yield* startBootstrapService({ database });
      const preview = yield* first.service.preview(previewParameters);
      const restarted = yield* startBootstrapService({ database });
      sendConfirmation(restarted.channel, confirmationFor(preview));

      expect(
        yield* codeOf(restarted.service.apply(applyParametersFor(preview))),
      ).toBe("bootstrap_binding_mismatch");
      expect(writeCounts(database)).toEqual(EMPTY_COUNTS);
    }),
  );
});

describe("bootstrap authority and concurrency", () => {
  it.effect(
    "fails closed and disposes the channel when the authority changed",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview));
        node.authority.changed = true;
        const parameters = applyParametersFor(preview);

        expect(yield* codeOf(node.service.apply(parameters))).toBe(
          "bootstrap_authority_unavailable",
        );
        node.authority.changed = false;

        expect(yield* codeOf(node.service.apply(parameters))).toBe(
          "bootstrap_authority_unavailable",
        );
        expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
          "bootstrap_authority_unavailable",
        );
        expectDisposed(node.channel);
        expect(node.authority.verifies).toBe(1);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
      }),
  );

  it.effect(
    "refuses a queued apply whose authority changed while it waited",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview));
        yield* node.gate.take(1);
        const queued = yield* Effect.forkChild(
          codeOf(node.service.apply(applyParametersFor(preview))),
        );
        yield* Deferred.await(node.commitEntered);

        node.authority.changed = true;
        yield* node.gate.release(1);

        expect(yield* Fiber.join(queued)).toBe(
          "bootstrap_authority_unavailable",
        );
        expect(node.authority.verifies).toBe(1);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
        expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
          "bootstrap_authority_unavailable",
        );
      }),
  );

  it.effect(
    "refuses a queued apply whose preview expired while it waited",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview));
        yield* node.gate.take(1);
        const queued = yield* Effect.forkChild(
          codeOf(node.service.apply(applyParametersFor(preview))),
        );
        yield* Deferred.await(node.commitEntered);

        yield* TestClock.adjust("2 minutes");
        yield* node.gate.release(1);

        expect(yield* Fiber.join(queued)).toBe("bootstrap_preview_expired");
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
      }),
  );

  it.effect("commits once when an identical apply races, then replays it", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();
      const preview = yield* node.service.preview(previewParameters);
      sendConfirmation(node.channel, confirmationFor(preview));
      const parameters = applyParametersFor(preview);
      yield* node.gate.take(1);
      const first = yield* Effect.forkChild(node.service.apply(parameters));
      yield* Deferred.await(node.commitEntered);

      expect(yield* answerOrPending(node.service.apply(parameters))).toBe(
        "saturated",
      );
      yield* node.gate.release(1);
      const committed = yield* Fiber.join(first);
      const replayed = yield* node.service.apply(parameters);

      expect(committed.delivery).toBe("new");
      expect(replayed).toEqual({ ...committed, delivery: "duplicate" });
      expect(node.calls.commit).toBe(1);
      expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
    }),
  );

  it.effect(
    "refuses concurrent bootstrap calls at once while the first waits for its confirmation",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        const parameters = applyParametersFor(preview);
        const settling = yield* Effect.forkChild(
          codeOf(node.service.apply(parameters)),
          { startImmediately: true },
        );

        const concurrent = [
          ...CONCURRENT_APPLIES.map(() => node.service.apply(parameters)),
          node.service.preview(previewParameters),
        ];

        const answers = yield* Effect.forEach(concurrent, answerOrPending);

        expect(answers).toEqual(concurrent.map(() => "saturated"));
        sendConfirmation(node.channel, confirmationFor(preview));
        expect(yield* Fiber.join(settling)).toBe("succeeded");
        expect(node.calls.commit).toBe(1);
        expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
      }),
  );

  ARRIVAL_ORDERS.forEach(([label, otherFirst]) => {
    it.effect(`commits only the pending intent when ${label} arrives`, () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        sendConfirmation(node.channel, confirmationFor(preview));
        const pending = codeOf(node.service.apply(applyParametersFor(preview)));
        const other = codeOf(
          node.service.apply({
            ...applyParametersFor(preview),
            commandId: "command_other",
            workspaceName: "Other Workspace",
          }),
        );

        const codes = yield* Effect.all(
          otherFirst ? [other, pending] : [pending, other],
        );

        expect(codes).toEqual(
          otherFirst
            ? ["bootstrap_binding_mismatch", "succeeded"]
            : ["succeeded", "bootstrap_already_completed"],
        );
        expect(node.calls.commit).toBe(1);
        expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
        expect(
          node.database.prepare("SELECT name FROM team_workspaces").get(),
        ).toEqual({ name: previewParameters.workspaceName });
      }),
    );
  });

  it.effect("rejects the same command with another digest after commit", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();
      const preview = yield* node.service.preview(previewParameters);
      sendConfirmation(node.channel, confirmationFor(preview));
      const parameters = applyParametersFor(preview);
      yield* node.service.apply(parameters);

      expect(
        yield* codeOf(
          node.service.apply({ ...parameters, inputDigest: OTHER_DIGEST }),
        ),
      ).toBe("idempotency_conflict");
      expect(writeCounts(node.database)).toEqual(COMMITTED_COUNTS);
    }),
  );
});

describe("bootstrap channel lifetime", () => {
  BROKEN_CHANNELS.forEach(([label, break_]) => {
    it.effect(`closes the bootstrap when the channel ${label}`, () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);
        break_(node.channel, preview);

        expect(
          yield* codeOf(node.service.apply(applyParametersFor(preview))),
        ).toBe("bootstrap_channel_invalid");
        expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
          "bootstrap_channel_invalid",
        );
        expect(node.calls.commit).toBe(0);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
        expectDisposed(node.channel);
      }),
    );
  });

  it.effect(
    "destroys the inherited channel when the service scope closes",
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const node = yield* startBootstrapService().pipe(Scope.provide(scope));
        yield* Deferred.await(node.channelOpened);
        expect(node.opened.count).toBe(1);
        expect(node.channel.destroyed).toBe(false);

        yield* Scope.close(scope, Exit.void);

        expectDisposed(node.channel);
      }),
  );
});

describe("bootstrap deadlines", () => {
  it.effect(
    "disposes the channel at exactly two minutes without another request",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        const preview = yield* node.service.preview(previewParameters);

        yield* TestClock.adjust(119_999);
        expect(node.channel.destroyed).toBe(false);

        yield* TestClock.adjust(1);
        yield* channelClosed(node.channel);

        expectDisposed(node.channel);
        expect(
          yield* codeOf(node.service.apply(applyParametersFor(preview))),
        ).toBe("bootstrap_preview_expired");
        expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
          "bootstrap_preview_expired",
        );
        expect(node.calls.commit).toBe(0);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
      }),
  );

  it.effect("drops a delivered confirmation when its preview expires", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();
      const preview = yield* node.service.preview(previewParameters);
      sendConfirmation(node.channel, confirmationFor(preview));
      yield* channelClosed(node.channel);

      yield* TestClock.adjust("2 minutes");

      expect(
        yield* codeOf(node.service.apply(applyParametersFor(preview))),
      ).toBe("bootstrap_preview_expired");
      expect(yield* codeOf(node.service.preview(previewParameters))).toBe(
        "bootstrap_preview_expired",
      );
      expect(node.calls.commit).toBe(0);
      expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
    }),
  );

  it.effect(
    "closes the channel when no confirmation arrives in five minutes",
    () =>
      Effect.gen(function* () {
        const node = yield* startBootstrapService();
        yield* TestClock.adjust("4 minutes");
        const preview = yield* node.service.preview(previewParameters);

        yield* TestClock.adjust("1 minute");

        expect(
          yield* codeOf(node.service.apply(applyParametersFor(preview))),
        ).toBe("bootstrap_preview_expired");
        expectDisposed(node.channel);
        expect(node.calls.commit).toBe(0);
        expect(writeCounts(node.database)).toEqual(EMPTY_COUNTS);
      }),
  );
});
