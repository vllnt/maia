import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { listPersistedReceipts } from "../command-receipt/storage/index.js";
import { getPersistedCommand } from "../storage/journal/index.js";
import {
  BRANCH,
  COMMITTED,
  MERGED,
  OPERATOR,
  REPOSITORY,
  revisionOf,
  type ShipFixture,
} from "../testing/seeds/index.js";

import { confirmMerge } from "./merge.js";
import {
  confirmationOf,
  merges,
  OPEN,
  preview,
  withPull,
} from "./testing/merge.js";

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
