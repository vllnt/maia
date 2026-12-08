import { it } from "@effect/vitest";
import {
  prMergeConfirmResultSchema,
  prMergePreviewResultSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  BRANCH,
  COMMITTED,
  type FakePull,
  makeShipFixture,
  MERGED,
  OPERATOR,
  REPOSITORY,
  revisionOf,
  type ShipFixture,
} from "../testing/ship.js";

import type { ShipInput } from "./contract.js";
import { confirmMerge, previewMerge } from "./merge.js";

const OPEN: FakePull = {
  base: "main",
  body: "",
  draft: false,
  head: BRANCH,
  headRevision: COMMITTED,
  number: 7,
  state: "open",
  title: "Fix the login page",
};

const withPull = (pull: Partial<FakePull> = {}) =>
  makeShipFixture().pipe(
    Effect.tap((fixture) =>
      Effect.sync(() => {
        fixture.codeHost.state.pulls.set(7, { ...OPEN, ...pull });
      }),
    ),
  );

const preview = (
  fixture: ShipFixture,
  input: Partial<ShipInput<"pr.merge.preview">> = {},
) =>
  previewMerge(fixture.services, OPERATOR, {
    commandId: "command_merge",
    number: 7,
    repository: REPOSITORY,
    ...input,
  });

const confirmationOf = (
  previewed: Effect.Success<ReturnType<typeof previewMerge>>,
): ShipInput<"pr.merge.confirm"> => ({
  commandId: previewed.commandId,
  headRevision: previewed.headRevision,
  inputDigest: previewed.inputDigest,
  mergeMethod: previewed.mergeMethod,
  number: previewed.number,
  proof: previewed.proof,
  repository: previewed.repository,
  validUntil: previewed.validUntil,
});

const merges = (fixture: ShipFixture) =>
  fixture.codeHost.state.calls.filter(({ method }) => method === "PUT");

describe("previewing a merge", () => {
  it.effect(
    "shows the head, the base and the repository's one allowed method, squash",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const previewed = yield* preview(fixture);
        expect(prMergePreviewResultSchema.parse(previewed)).toEqual(previewed);
        expect(previewed).toMatchObject({
          allowedMethods: ["squash"],
          base: "main",
          head: BRANCH,
          headRevision: COMMITTED,
          mergeMethod: "squash",
          mergeState: "clean",
          method: "pr.merge.preview",
          title: "Fix the login page",
          url: "https://github.com/acme/app/pull/7",
        });
      }),
  );

  it.effect(
    "refuses a method the repository disallows, a closed pull request and a head other than the pinned one",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        expect(
          (yield* Effect.flip(preview(fixture, { mergeMethod: "rebase" })))
            .message,
        ).toContain("does not allow a rebase merge; it allows squash");
        expect(
          (yield* Effect.flip(
            preview(fixture, { expectedHeadRevision: revisionOf("f") }),
          )).message,
        ).toContain("head moved");
        expect(
          (yield* Effect.flip(preview(fixture, { expectedBase: "release" })))
            .message,
        ).toContain("base or head branch changed");
        const closed = yield* withPull({ state: "closed" });
        expect((yield* Effect.flip(preview(closed))).message).toContain(
          "not open",
        );
        fixture.codeHost.state.allowed.merge = true;
        expect(yield* preview(fixture, { mergeMethod: "merge" })).toMatchObject(
          { allowedMethods: ["squash", "merge"], mergeMethod: "merge" },
        );
      }),
  );
});

describe("confirming a merge", () => {
  it.effect(
    "merges at the previewed head under a receipt on the pull request, once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        const merged = yield* confirmMerge(
          fixture.services,
          OPERATOR,
          confirmation,
        );
        expect(prMergeConfirmResultSchema.parse(merged)).toEqual(merged);
        expect(merged).toMatchObject({
          delivery: "new",
          headRevision: COMMITTED,
          mergeRevision: MERGED,
          receipt: {
            method: "pr.merge.confirm",
            target: { id: "acme:app:7", type: "pull-request" },
          },
        });
        expect(merges(fixture)).toMatchObject([
          { fields: { ["merge_method"]: "squash", sha: COMMITTED } },
        ]);
        yield* TestClock.adjust("1 hour");
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, confirmation),
        ).toEqual({ ...merged, delivery: "duplicate" });
        expect(merges(fixture)).toHaveLength(1);
      }),
  );

  it.effect(
    "refuses a head that moved since the preview and merges nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.pulls.set(7, {
          ...OPEN,
          headRevision: revisionOf("f"),
        });
        const error = yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        expect(error.message).toContain("head moved");
        expect(merges(fixture)).toEqual([]);
      }),
  );

  it.effect(
    "names the code host's own refusal of a moved head as a moved head",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "conflict",
        });
        const error = yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        expect(error).toMatchObject({
          code: "storage_conflict",
          retryable: true,
        });
        expect(error.message).toContain("head moved");
      }),
  );

  it.effect(
    "records a merge someone else made at the head before this command ran as observed",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.pulls.set(7, {
          ...OPEN,
          mergeRevision: MERGED,
          state: "closed",
        });
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, confirmation),
        ).toMatchObject({
          delivery: "new",
          mergeRevision: MERGED,
          outcome: "observed",
        });
        expect(merges(fixture)).toEqual([]);
      }),
  );

  it.effect(
    "records its own merge as merged when the first answer was lost",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          lost: true,
          match: /^PUT /u,
          reason: "unavailable",
        });
        yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        yield* TestClock.adjust("1 hour");
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, confirmation),
        ).toMatchObject({
          delivery: "new",
          mergeRevision: MERGED,
          outcome: "merged",
        });
        expect(merges(fixture)).toHaveLength(1);
      }),
  );

  it.effect("merges once when two confirmations of one command overlap", () =>
    Effect.gen(function* () {
      const fixture = yield* withPull();
      const confirmation = confirmationOf(yield* preview(fixture));
      const entered = yield* Deferred.make<boolean>();
      const release = yield* Deferred.make<boolean>();
      fixture.codeHost.state.holds.push({
        match: /^PUT /u,
        until: Deferred.succeed(entered, true).pipe(
          Effect.andThen(Deferred.await(release)),
        ),
      });
      const first = yield* Effect.forkChild(
        confirmMerge(fixture.services, OPERATOR, confirmation),
      );
      yield* Deferred.await(entered);
      const second = yield* Effect.flip(
        confirmMerge(fixture.services, OPERATOR, confirmation),
      );
      expect(second).toMatchObject({
        code: "storage_conflict",
        retryable: true,
      });
      expect(second.message).toContain("running");
      yield* Deferred.succeed(release, true);
      expect(yield* Fiber.join(first)).toMatchObject({ delivery: "new" });
      expect(merges(fixture)).toHaveLength(1);
    }),
  );

  it.effect(
    "lets the command run again after a confirmation is interrupted mid-flight or fails",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        const entered = yield* Deferred.make<boolean>();
        fixture.codeHost.state.holds.push({
          match: /^PUT /u,
          until: Deferred.succeed(entered, true).pipe(
            Effect.andThen(Effect.never),
          ),
        });
        const first = yield* Effect.forkChild(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(first);
        fixture.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "conflict",
        });
        const failed = yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        expect(failed.message).toContain("head moved");
        yield* TestClock.adjust("1 hour");
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, confirmation),
        ).toMatchObject({ delivery: "new", outcome: "merged" });
        expect(merges(fixture)).toHaveLength(3);
        expect(fixture.codeHost.state.pulls.get(7)).toMatchObject({
          mergeRevision: MERGED,
        });
      }),
  );

  it.effect(
    "refuses a pull request retargeted to another base since the preview, and merges nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.pulls.set(7, { ...OPEN, base: "release" });
        const error = yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        expect(error.message).toContain("no longer matches its preview");
        expect(merges(fixture)).toEqual([]);
      }),
  );

  it.effect(
    "answers a replay with its stored receipt and refuses an edited pull request or method under its command",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        const merged = yield* confirmMerge(
          fixture.services,
          OPERATOR,
          confirmation,
        );
        const edited = [
          yield* Effect.flip(
            confirmMerge(fixture.services, OPERATOR, {
              ...confirmation,
              number: 8,
            }),
          ),
          yield* Effect.flip(
            confirmMerge(fixture.services, OPERATOR, {
              ...confirmation,
              mergeMethod: "merge",
            }),
          ),
        ];
        edited.forEach((error) => {
          expect(error.message).toContain("different input");
        });
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, confirmation),
        ).toEqual({ ...merged, delivery: "duplicate" });
        expect(merges(fixture)).toHaveLength(1);
      }),
  );

  it.effect(
    "refuses an edited method, a forged proof and an expired preview",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        const errors = [
          yield* Effect.flip(
            confirmMerge(fixture.services, OPERATOR, {
              ...confirmation,
              mergeMethod: "merge",
            }),
          ),
          yield* Effect.flip(
            confirmMerge(fixture.services, "actor_other", confirmation),
          ),
        ];
        yield* TestClock.adjust("31 seconds");
        errors.push(
          yield* Effect.flip(
            confirmMerge(fixture.services, OPERATOR, confirmation),
          ),
        );
        errors.forEach((error) => {
          expect(error.message).toContain("no longer matches its preview");
        });
        expect(merges(fixture)).toEqual([]);
      }),
  );
});
