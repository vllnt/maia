import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import { Effect, Fiber, Layer, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { teamWorkspaceBootstrapPreviewResultSchema } from "../../../../packages/protocol/dist/team-workspace/contract.js";

import { BootstrapConfirmationReader } from "./bootstrap-confirmation-reader.js";
import {
  BootstrapLauncherAuthority,
  type BootstrapLauncherContext,
  BootstrapPreviewError,
  BootstrapPreviewService,
} from "./bootstrap-preview.js";

const intent = {
  commandId: "command_01",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada",
  schemaVersion: 1,
  workspaceName: "Ada's Workspace",
} as const;
const initial: BootstrapLauncherContext = {
  nodeEpoch: "epoch_01",
  ownership: "unowned",
  profileOwnerBinding: "private_profile_owner_metadata_01",
};
const fixture = Effect.gen(function* () {
  const context = yield* Ref.make(initial);
  const count = yield* Ref.make(0);
  const reads = yield* Ref.make(0);
  const unavailable = yield* Ref.make(false);
  const readDelay = yield* Ref.make(0);
  const reserveDelay = yield* Ref.make(0);
  const authority = Layer.succeed(BootstrapLauncherAuthority, {
    read: Effect.gen(function* () {
      yield* Ref.update(reads, (n) => n + 1);
      const delay = yield* Ref.get(readDelay);
      yield* delay === Infinity ? Effect.never : Effect.sleep(delay);
      if (yield* Ref.get(unavailable))
        return yield* Effect.fail(
          new BootstrapPreviewError("bootstrap_authority_unavailable"),
        );
      return yield* Ref.get(context);
    }),
    reserveIds: Ref.updateAndGet(count, (value) => value + 1).pipe(
      Effect.tap(() =>
        Ref.get(reserveDelay).pipe(
          Effect.flatMap((delay) =>
            delay === Infinity ? Effect.never : Effect.sleep(delay),
          ),
        ),
      ),
      Effect.map((n) => ({
        clientId: `client_${String(n)}`,
        deviceId: `device_${String(n)}`,
        nodeId: `node_${String(n)}`,
        previewId: `preview_${String(n)}`,
        teamWorkspaceId: `team_workspace_${String(n)}`,
        userId: `user_${String(n)}`,
      })),
    ),
  });
  return {
    context,
    count,
    layer: BootstrapPreviewService.layer.pipe(Layer.provide(authority)),
    readDelay,
    reads,
    reserveDelay,
    unavailable,
  };
});

const approval = (value: unknown) =>
  BootstrapConfirmationReader.layer({
    close: Effect.void,
    read: Stream.succeed(new TextEncoder().encode(JSON.stringify(value))),
  });
const applyInput = (p: { inputDigest: string; previewId: string }) => ({
  ...intent,
  inputDigest: p.inputDigest,
  previewId: p.previewId,
});

describe("internal bootstrap consume", () => {
  it.effect(
    "rejects preview and consume contention without invalidating active consumption",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        yield* Effect.gen(function* () {
          const service = yield* BootstrapPreviewService;
          const p = yield* service.preview(intent);
          const reader = BootstrapConfirmationReader.layer({
            close: Effect.void,
            read: Stream.fromEffect(
              Effect.sleep("1 second").pipe(
                Effect.as(
                  new TextEncoder().encode(
                    JSON.stringify({
                      commandId: p.commandId,
                      inputDigest: p.inputDigest,
                      kind: "team-workspace.bootstrap.confirmation",
                      nodeEpoch: p.nodeEpoch,
                      previewId: p.previewId,
                      schemaVersion: 1,
                    }),
                  ),
                ),
              ),
            ),
          });
          const active = yield* service
            .consume(applyInput(p))
            .pipe(
              Effect.provide(reader),
              Effect.forkChild({ startImmediately: true }),
            );
          const reads = yield* Ref.get(f.reads);
          expect((yield* service.preview(intent).pipe(Effect.flip)).code).toBe(
            "idempotency_conflict",
          );
          expect(
            (yield* service
              .consume(applyInput(p))
              .pipe(Effect.flip, Effect.provide(approval({})))).code,
          ).toBe("idempotency_conflict");
          expect(yield* Ref.get(f.reads)).toBe(reads);
          yield* TestClock.adjust("1 second");
          expect((yield* Fiber.join(active)).preview).toEqual(p);
          expect((yield* service.preview(intent).pipe(Effect.flip)).code).toBe(
            "bootstrap_binding_mismatch",
          );
        }).pipe(Effect.provide(f.layer));
      }),
  );
  it.effect("isolates pending intent and result from caller mutation", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const service = yield* BootstrapPreviewService;
        const input = { ...intent };
        const p = yield* service.preview(input);
        const original = { ...p };
        Object.assign(input, { workspaceName: "Changed" });
        Object.assign(p, { inputDigest: "changed", previewId: "changed" });
        const prepared = yield* service.consume(applyInput(original)).pipe(
          Effect.provide(
            approval({
              commandId: original.commandId,
              inputDigest: original.inputDigest,
              kind: "team-workspace.bootstrap.confirmation",
              nodeEpoch: original.nodeEpoch,
              previewId: original.previewId,
              schemaVersion: 1,
            }),
          ),
        );
        expect(prepared).toEqual({
          intent: applyInput(original),
          preview: original,
        });
        expect(prepared.preview).not.toBe(p);
      }).pipe(Effect.provide(f.layer));
    }),
  );
  it.effect(
    "rejects approval after ownership changes or authority reads exceed TTL",
    () =>
      Effect.forEach(
        ["owner", "slow", "interrupt", "wrongFrame"] as const,
        (mode) =>
          Effect.gen(function* () {
            const f = yield* fixture;
            yield* Effect.gen(function* () {
              const service = yield* BootstrapPreviewService;
              const p = yield* service.preview(intent);
              const frame = {
                commandId: mode === "wrongFrame" ? "wrong" : p.commandId,
                inputDigest: p.inputDigest,
                kind: "team-workspace.bootstrap.confirmation",
                nodeEpoch: p.nodeEpoch,
                previewId: p.previewId,
                schemaVersion: 1,
              };
              const reader = BootstrapConfirmationReader.layer({
                close: Effect.void,
                read: Stream.fromEffect(
                  Effect.sleep("1 second").pipe(
                    Effect.as(new TextEncoder().encode(JSON.stringify(frame))),
                  ),
                ),
              });
              const fiber = yield* service
                .consume(applyInput(p))
                .pipe(
                  Effect.result,
                  Effect.provide(reader),
                  Effect.forkChild({ startImmediately: true }),
                );
              if (mode === "owner")
                yield* Ref.set(f.context, {
                  ...initial,
                  ownership: "owned" as const,
                });
              if (mode === "slow") yield* Ref.set(f.readDelay, 120_000);
              if (mode === "interrupt") yield* Fiber.interrupt(fiber);
              else {
                yield* TestClock.adjust("1 second");
                if (mode === "slow") yield* TestClock.adjust("119 seconds");
                const result = yield* Fiber.join(fiber);
                expect(result._tag).toBe("Failure");
                if (result._tag === "Failure")
                  expect(result.failure.code).toBe(
                    {
                      owner: "bootstrap_already_completed",
                      slow: "bootstrap_preview_expired",
                      wrongFrame: "bootstrap_binding_mismatch",
                    }[mode],
                  );
              }
              yield* Ref.set(f.context, initial);
              yield* Ref.set(f.readDelay, 0);
              expect(
                (yield* service.preview(intent).pipe(Effect.flip)).code,
              ).toBe("bootstrap_binding_mismatch");
            }).pipe(Effect.provide(f.layer));
          }),
      ),
  );

  it.effect(
    "prepares once under concurrency and permanently rejects reuse",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        yield* Effect.gen(function* () {
          const service = yield* BootstrapPreviewService;
          const p = yield* service.preview(intent);
          const results = yield* Effect.all(
            [1, 2].map(() =>
              service.consume(applyInput(p)).pipe(Effect.result),
            ),
            { concurrency: 2 },
          ).pipe(
            Effect.provide(
              approval({
                commandId: p.commandId,
                inputDigest: p.inputDigest,
                kind: "team-workspace.bootstrap.confirmation",
                nodeEpoch: p.nodeEpoch,
                previewId: p.previewId,
                schemaVersion: 1,
              }),
            ),
          );
          expect(results.filter((r) => r._tag === "Success")).toHaveLength(1);
          const success = results.find((r) => r._tag === "Success");
          expect(success?.success).toEqual({
            intent: applyInput(p),
            preview: p,
          });
          expect((yield* service.preview(intent).pipe(Effect.flip)).code).toBe(
            "bootstrap_binding_mismatch",
          );
        }).pipe(Effect.provide(f.layer));
      }),
  );
  it.effect(
    "rejects wrong bindings and caller reserved IDs without preparation",
    () =>
      Effect.forEach(
        [
          { commandId: "wrong" },
          { inputDigest: `sha256:${"0".repeat(64)}` },
          { nodeId: "wrong" },
          { proof: "a".repeat(43) },
          { expectedBootstrapRevision: "1" },
        ],
        (patch) =>
          Effect.gen(function* () {
            const f = yield* fixture;
            yield* Effect.gen(function* () {
              const service = yield* BootstrapPreviewService;
              const p = yield* service.preview(intent);
              const error = yield* service
                .consume({ ...applyInput(p), ...patch })
                .pipe(Effect.flip);
              expect(error.code).toBe(
                "commandId" in patch || "inputDigest" in patch
                  ? "bootstrap_binding_mismatch"
                  : "invalid_parameters",
              );
              yield* service.preview(intent).pipe(Effect.flip);
            }).pipe(Effect.provide(f.layer), Effect.provide(approval({})));
          }),
      ),
  );
  it.effect(
    "bounds confirmation waiting by preview TTL and rejects late approval",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        yield* Effect.gen(function* () {
          const service = yield* BootstrapPreviewService;
          const p = yield* service.preview(intent);
          yield* TestClock.adjust("1 minute");
          const fiber = yield* service
            .consume(applyInput(p))
            .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
          yield* TestClock.adjust("1 minute");
          expect((yield* Fiber.join(fiber)).code).toBe(
            "bootstrap_preview_expired",
          );
          expect((yield* service.preview(intent).pipe(Effect.flip)).code).toBe(
            "bootstrap_binding_mismatch",
          );
        }).pipe(
          Effect.provide(f.layer),
          Effect.provide(
            BootstrapConfirmationReader.layer({
              close: Effect.void,
              read: Stream.never,
            }),
          ),
        );
      }),
  );
});

describe("internal bootstrap preview", () => {
  it.effect("bounds initial authority acquisition", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Ref.set(f.readDelay, Infinity);
      const fiber = yield* BootstrapPreviewService.pipe(
        Effect.provide(f.layer),
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("2 minutes");
      expect((yield* Fiber.join(fiber)).code).toBe(
        "bootstrap_authority_unavailable",
      );
      expect(yield* Ref.get(f.count)).toBe(0);
    }),
  );

  it.effect(
    "rejects contention without queuing and releases preview permits on timeout or interruption",
    () =>
      Effect.forEach(["read", "reserve"] as const, (boundary) =>
        Effect.forEach(["timeout", "interrupt"] as const, (ending) =>
          Effect.gen(function* () {
            const f = yield* fixture;
            yield* Effect.gen(function* () {
              const service = yield* BootstrapPreviewService;
              const delay = boundary === "read" ? f.readDelay : f.reserveDelay;
              yield* Ref.set(delay, Infinity);
              const active = yield* service
                .preview(intent)
                .pipe(
                  Effect.flip,
                  Effect.forkChild({ startImmediately: true }),
                );
              const reads = yield* Ref.get(f.reads);
              const reservations = yield* Ref.get(f.count);
              expect(
                (yield* service.preview(intent).pipe(Effect.flip)).code,
              ).toBe("idempotency_conflict");
              expect(
                (yield* service
                  .consume({})
                  .pipe(Effect.flip, Effect.provide(approval({})))).code,
              ).toBe("idempotency_conflict");
              expect(yield* Ref.get(f.reads)).toBe(reads);
              expect(yield* Ref.get(f.count)).toBe(reservations);
              if (ending === "interrupt") yield* Fiber.interrupt(active);
              else {
                yield* TestClock.adjust("2 minutes");
                expect((yield* Fiber.join(active)).code).toBe(
                  "bootstrap_preview_expired",
                );
              }
              yield* Ref.set(delay, 0);
              const fresh = yield* service.preview(intent);
              expect(fresh.previewId).toBe(
                `preview_${String(reservations + 1)}`,
              );
              expect(yield* Ref.get(f.count)).toBe(reservations + 1);
            }).pipe(Effect.provide(f.layer));
          }),
        ),
      ),
  );

  it.effect(
    "includes the first preview authority read in its fixed expiry",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        yield* Effect.gen(function* () {
          const service = yield* BootstrapPreviewService;
          yield* Ref.set(f.readDelay, 30_000);
          const active = yield* service
            .preview(intent)
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* TestClock.adjust("1 minute");
          const p = yield* Fiber.join(active);
          expect(Date.parse(p.issuedAt)).toBe(0);
          expect(Date.parse(p.expiresAt)).toBe(120_000);
        }).pipe(Effect.provide(f.layer));
      }),
  );
  it.effect("rejects previews that expire during ID reservation", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const service = yield* BootstrapPreviewService;
        yield* Ref.set(f.reserveDelay, 120_000);
        const fiber = yield* service
          .preview(intent)
          .pipe(Effect.result, Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust("2 minutes");
        const result = yield* Fiber.join(fiber);
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("bootstrap_preview_expired");
        yield* Ref.set(f.reserveDelay, 0);
        expect((yield* service.preview(intent)).previewId).toBe("preview_2");
      }).pipe(Effect.provide(f.layer));
    }),
  );
  it.effect("drops a pending preview when the clock moves backwards", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const service = yield* BootstrapPreviewService;
        yield* TestClock.adjust("1 minute");
        const first = yield* service.preview(intent);
        yield* TestClock.setTime(0);
        const second = yield* service.preview(intent);
        expect(second.previewId).not.toBe(first.previewId);
        expect(second.inputDigest).not.toBe(first.inputDigest);
        expect(Date.parse(second.expiresAt)).toBe(120_000);
      }).pipe(Effect.provide(f.layer));
    }),
  );
  it.effect(
    "reserves exact IDs and a coherent v1 digest without a token or receipt",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        yield* Effect.gen(function* () {
          const service = yield* BootstrapPreviewService;
          const result = yield* service.preview(intent);
          const canonical = {
            ...intent,
            clientId: result.clientId,
            deviceId: result.deviceId,
            method: "team-workspace.bootstrap.apply",
            nodeEpoch: result.nodeEpoch,
            nodeId: result.nodeId,
            previewId: result.previewId,
            teamWorkspaceId: result.teamWorkspaceId,
            userId: result.userId,
          };
          const digest = yield* Effect.sync(() =>
            createHash("sha256")
              .update(
                JSON.stringify(
                  Object.fromEntries(
                    Object.entries(canonical).sort(([a], [b]) =>
                      a.localeCompare(b, "en"),
                    ),
                  ),
                ),
              )
              .digest("hex"),
          );
          expect(result.inputDigest).toBe(`sha256:${digest}`);
          expect(result).toMatchObject({
            commandId: intent.commandId,
            nodeEpoch: "epoch_01",
            previewId: "preview_1",
            releaseQualified: false,
          });
          expect(
            Date.parse(result.expiresAt) - Date.parse(result.issuedAt),
          ).toBe(120_000);
          expect(
            teamWorkspaceBootstrapPreviewResultSchema.parse(result),
          ).toEqual(result);
          expect(result).not.toHaveProperty("proof");
          expect(result).not.toHaveProperty("receipt");
          expect(JSON.stringify(result)).not.toContain(
            initial.profileOwnerBinding,
          );
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect(
    "rejects caller authority and malformed names without reserving IDs",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        yield* Effect.gen(function* () {
          const service = yield* BootstrapPreviewService;
          const invalid = [
            undefined,
            { ...intent, ownerDisplayName: " Ada" },
            { ...intent, workspaceName: "e\u0301" },
            { ...intent, workspaceName: "a\n" },
            { ...intent, workspaceName: "é".repeat(81) },
            { ...intent, expectedBootstrapRevision: "1" },
            ...[
              "userId",
              "deviceId",
              "role",
              "nodeEpoch",
              "profile",
              "uid",
              "authoritySource",
              "proof",
              "issuedAt",
            ].map((field) => ({ ...intent, [field]: "caller" })),
          ];
          yield* Effect.forEach(invalid, (input) =>
            service.preview(input).pipe(
              Effect.flip,
              Effect.tap((error) =>
                Effect.sync(() => {
                  expect(error.code).toBe("invalid_parameters");
                }),
              ),
            ),
          );
          expect(yield* Ref.get(f.count)).toBe(0);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect(
    "caps concurrent pending previews, expires at exactly two minutes, and resets on restart",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const run = Effect.gen(function* () {
          const service = yield* BootstrapPreviewService;
          const results = yield* Effect.all(
            [
              service.preview(intent).pipe(Effect.result),
              service
                .preview({ ...intent, commandId: "command_02" })
                .pipe(Effect.result),
            ],
            { concurrency: 2 },
          );
          expect(
            results.filter((result) => result._tag === "Success"),
          ).toHaveLength(1);
          yield* TestClock.adjust("119999 millis");
          expect((yield* service.preview(intent).pipe(Effect.flip)).code).toBe(
            "idempotency_conflict",
          );
          yield* TestClock.adjust("1 millis");
          expect((yield* service.preview(intent)).previewId).toBe("preview_2");
        });
        yield* run.pipe(Effect.provide(f.layer));
        const restarted = yield* Effect.gen(function* () {
          return yield* (yield* BootstrapPreviewService).preview(intent);
        }).pipe(Effect.provide(f.layer));
        expect(restarted.previewId).toBe("preview_3");
      }),
  );

  it.effect(
    "fails closed on existing ownership and permanently invalidates changed context",
    () =>
      Effect.forEach(
        [
          { ...initial, ownership: "owned" as const },
          { ...initial, ownership: "inconsistent" as const },
          { ...initial, nodeEpoch: "epoch_other" },
          { ...initial, profileOwnerBinding: "other_profile" },
        ],
        (changed) =>
          Effect.gen(function* () {
            const f = yield* fixture;
            yield* Effect.gen(function* () {
              const service = yield* BootstrapPreviewService;
              yield* service.preview(intent);
              yield* Ref.set(f.context, changed);
              const error = yield* service.preview(intent).pipe(Effect.flip);
              expect(error.code).toBe(
                (
                  {
                    inconsistent: "bootstrap_integrity_failed",
                    owned: "bootstrap_already_completed",
                    unowned: "bootstrap_binding_mismatch",
                  } as const
                )[changed.ownership],
              );
              yield* Ref.set(f.context, initial);
              expect(
                (yield* service.preview(intent).pipe(Effect.flip)).code,
              ).toBe("bootstrap_binding_mismatch");
              expect(yield* Ref.get(f.count)).toBe(1);
            }).pipe(Effect.provide(f.layer));
            yield* Ref.set(f.context, {
              ...initial,
              ownership: "owned" as const,
            });
            yield* Effect.gen(function* () {
              expect(
                (yield* (yield* BootstrapPreviewService)
                  .preview(intent)
                  .pipe(Effect.flip)).code,
              ).toBe("bootstrap_already_completed");
            }).pipe(Effect.provide(f.layer));
          }),
      ),
  );

  it.effect("disposes pending state when authority revalidation fails", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* Effect.gen(function* () {
        const service = yield* BootstrapPreviewService;
        yield* service.preview(intent);
        yield* Ref.set(f.unavailable, true);
        expect((yield* service.preview(intent).pipe(Effect.flip)).code).toBe(
          "bootstrap_authority_unavailable",
        );
        yield* Ref.set(f.unavailable, false);
        expect((yield* service.preview(intent).pipe(Effect.flip)).code).toBe(
          "bootstrap_binding_mismatch",
        );
      }).pipe(Effect.provide(f.layer));
    }),
  );
});
