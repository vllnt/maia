import { it } from "@effect/vitest";
import {
  prMergeConfirmResultSchema,
  prMergePreviewResultSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { listPersistedReceipts } from "../command-receipt/storage/index.js";
import { getPersistedCommand } from "../storage/journal/index.js";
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
            confirmMerge(fixture.services, OPERATOR, {
              ...confirmation,
              proof: "A".repeat(43),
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

/** The kinds the journal holds, which `observe.events` streams. */
const journalKinds = (fixture: ShipFixture) =>
  fixture.database
    .prepare("SELECT event_type AS kind FROM domain_events")
    .all()
    .map(({ kind }) => String(kind));

/** What `receipt.list` and `receipt.get` answer for every command. */
const receipts = (fixture: ShipFixture) =>
  listPersistedReceipts(fixture.database, {
    limit: 20,
  }).items.map(({ commandId }) => ({
    commandId,
    method: getPersistedCommand(fixture.database, commandId)?.method,
  }));

describe("a merge's claim on its command", () => {
  it.effect(
    "stays out of the receipts and the journal, after a failed and after a successful merge",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "unavailable",
        });
        yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        expect(receipts(fixture)).toEqual([]);
        expect(journalKinds(fixture)).not.toContain("pr.claimed");
        yield* confirmMerge(fixture.services, OPERATOR, confirmation);
        expect(receipts(fixture)).toEqual([
          { commandId: "command_merge", method: "pr.merge.confirm" },
        ]);
        expect(
          journalKinds(fixture).filter((kind) => kind.startsWith("pr.")),
        ).toEqual(["pr.merged"]);
      }),
  );

  it.effect(
    "refuses a confirmation that starts while another of its command reads the pull request, and merges once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        const entered = yield* Deferred.make<boolean>();
        const release = yield* Deferred.make<boolean>();
        fixture.codeHost.state.holds.push({
          match: /^GET repos\/acme\/app\/pulls\/7$/u,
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
        expect(second.message).toContain("running");
        yield* Deferred.succeed(release, true);
        expect(yield* Fiber.join(first)).toMatchObject({ outcome: "merged" });
        expect(merges(fixture)).toHaveLength(1);
      }),
  );

  it.effect(
    "takes a new preview of a command whose first attempt the code host refused, and merges",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const first = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "rejected",
        });
        yield* Effect.flip(confirmMerge(fixture.services, OPERATOR, first));
        yield* TestClock.adjust("1 second");
        const again = confirmationOf(yield* preview(fixture));
        expect(again.proof).not.toBe(first.proof);
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, again),
        ).toMatchObject({ delivery: "new", outcome: "merged" });
      }),
  );

  it.effect(
    "previews again a command whose merge landed while its answer was lost, and records it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        fixture.codeHost.state.refusals.push({
          lost: true,
          match: /^PUT /u,
          reason: "unavailable",
        });
        yield* Effect.flip(
          confirmMerge(
            fixture.services,
            OPERATOR,
            confirmationOf(yield* preview(fixture)),
          ),
        );
        yield* TestClock.adjust("1 hour");
        const again = confirmationOf(yield* preview(fixture));
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, again),
        ).toMatchObject({ mergeRevision: MERGED, outcome: "merged" });
        expect(merges(fixture)).toHaveLength(1);
      }),
  );

  it.effect(
    "leaves no claim after a refused merge: a late replay needs its seal, and another's merge reads as observed",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "rejected",
        });
        yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        fixture.codeHost.state.pulls.set(7, {
          ...OPEN,
          mergeRevision: MERGED,
          state: "closed",
        });
        expect(
          yield* confirmMerge(fixture.services, OPERATOR, confirmation),
        ).toMatchObject({ outcome: "observed" });
        const late = yield* withPull();
        const sealed = confirmationOf(yield* preview(late));
        late.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "rejected",
        });
        yield* Effect.flip(confirmMerge(late.services, OPERATOR, sealed));
        yield* TestClock.adjust("1 hour");
        const error = yield* Effect.flip(
          confirmMerge(late.services, OPERATOR, sealed),
        );
        expect(error.message).toContain("no longer matches its preview");
        expect(merges(late)).toHaveLength(1);
      }),
  );

  it.effect(
    "refuses a retry of a claimed command once the pull request moved to another base",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "unavailable",
        });
        yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        fixture.codeHost.state.pulls.set(7, { ...OPEN, base: "release" });
        const error = yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        expect(error.message).toContain("base or head branch changed");
        expect(merges(fixture)).toHaveLength(1);
      }),
  );

  it.effect(
    "previews no merged pull request under a claim of a ship or of another pull request",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull({
          mergeRevision: MERGED,
          state: "closed",
        });
        const claim = (method: string, inputJson: string) =>
          fixture.services.store.claim({
            identity: {
              actorId: OPERATOR,
              commandId: "command_merge",
              method,
              requestDigest: "a".repeat(64),
            },
            inputJson,
            targetJson: JSON.stringify({ base: "main", head: BRANCH }),
          });
        yield* claim(
          "session.git.ship.confirm",
          JSON.stringify({ commandId: "command_merge", title: "Ship" }),
        );
        const shipClaim = yield* Effect.flip(preview(fixture));
        expect(shipClaim.message).toContain("already used for different input");
        yield* fixture.services.store.release("command_merge");
        yield* claim(
          "pr.merge.confirm",
          JSON.stringify({
            commandId: "command_merge",
            headRevision: COMMITTED,
            mergeMethod: "squash",
            number: 8,
            repository: REPOSITORY,
          }),
        );
        const otherPull = yield* Effect.flip(preview(fixture));
        expect(otherPull.message).toContain("holds another merge");
        expect(merges(fixture)).toEqual([]);
      }),
  );

  it.effect(
    "previews a claimed merge by its claimed method, and refuses another method or a moved head",
    () =>
      Effect.gen(function* () {
        const fixture = yield* withPull();
        fixture.codeHost.state.allowed = {
          merge: true,
          rebase: false,
          squash: true,
        };
        const confirmation = confirmationOf(
          yield* preview(fixture, { mergeMethod: "merge" }),
        );
        fixture.codeHost.state.refusals.push({
          lost: true,
          match: /^PUT /u,
          reason: "unavailable",
        });
        yield* Effect.flip(
          confirmMerge(fixture.services, OPERATOR, confirmation),
        );
        yield* TestClock.adjust("1 second");
        const again = yield* preview(fixture);
        expect(again.mergeMethod).toBe("merge");
        expect(
          yield* confirmMerge(
            fixture.services,
            OPERATOR,
            confirmationOf(again),
          ),
        ).toMatchObject({ mergeMethod: "merge", outcome: "merged" });
        const fresh = yield* withPull();
        fresh.codeHost.state.allowed = {
          merge: true,
          rebase: false,
          squash: true,
        };
        const claimed = confirmationOf(
          yield* preview(fresh, { mergeMethod: "merge" }),
        );
        fresh.codeHost.state.refusals.push({
          match: /^PUT /u,
          reason: "unavailable",
        });
        yield* Effect.flip(confirmMerge(fresh.services, OPERATOR, claimed));
        const otherMethod = yield* Effect.flip(
          preview(fresh, { mergeMethod: "squash" }),
        );
        expect(otherMethod.message).toContain("holds another merge");
        fresh.codeHost.state.pulls.set(7, {
          ...OPEN,
          headRevision: revisionOf("f"),
        });
        const moved = yield* Effect.flip(preview(fresh));
        expect(moved.message).toContain("moved since this command claimed");
      }),
  );
});
