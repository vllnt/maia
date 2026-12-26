import { it } from "@effect/vitest";
import {
  sessionGitShipConfirmResultSchema,
  sessionGitShipPreviewResultSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  BRANCH,
  COMMITTED,
  HEAD,
  HEAD_TREE,
  makeShipFixture,
  OPERATOR,
  REPOSITORY,
  revisionOf,
  SESSION_ID,
  type ShipFixture,
  WORK_TREE,
} from "../testing/seeds/index.js";

import type { ShipInput } from "./contract.js";
import { confirmShip, previewShip } from "./ship.js";

type Preview = ShipInput<"session.git.ship.preview">;

const preview = (fixture: ShipFixture, input: Partial<Preview> = {}) =>
  previewShip(fixture.services, OPERATOR, {
    commandId: "command_ship",
    sessionId: SESSION_ID,
    ...input,
  });

/** The confirmation a person sends for a preview: what it sealed, nothing it read. */
const confirmationOf = (
  previewed: Effect.Success<ReturnType<typeof previewShip>>,
): ShipInput<"session.git.ship.confirm"> => ({
  body: previewed.body,
  commandId: previewed.commandId,
  draft: previewed.draft,
  headRevision: previewed.headRevision,
  inputDigest: previewed.inputDigest,
  ...(previewed.message === undefined ? {} : { message: previewed.message }),
  proof: previewed.proof,
  sessionId: previewed.sessionId,
  title: previewed.title,
  tree: previewed.tree,
  validUntil: previewed.validUntil,
});

const confirm = (
  fixture: ShipFixture,
  confirmation: ShipInput<"session.git.ship.confirm">,
) => confirmShip(fixture.services, OPERATOR, confirmation);

const writes = (fixture: ShipFixture) =>
  fixture.codeHost.state.calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, path }) => `${method} ${path}`);

describe("previewing a ship", () => {
  it.effect(
    "shows the branch, the files, the commit from the Session's title, the push and the pull request it opens",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const previewed = yield* preview(fixture);
        expect(sessionGitShipPreviewResultSchema.parse(previewed)).toEqual(
          previewed,
        );
        expect(previewed).toMatchObject({
          body: "",
          branch: BRANCH,
          commit: {
            author: { email: "1+octo@users.noreply.github.com", name: "Octo" },
            message: "Fix the login page",
          },
          deletions: 1,
          draft: false,
          files: [{ path: "src/app.ts", status: "modified" }],
          headRevision: HEAD,
          insertions: 3,
          method: "session.git.ship.preview",
          pullRequest: { action: "create", base: "main" },
          push: { branch: BRANCH, commits: 1, repository: REPOSITORY },
          title: "Fix the login page",
          totalFiles: 1,
          tree: WORK_TREE,
        });
        expect(writes(fixture)).toEqual([]);
        expect(fixture.worktree.state.commits).toEqual([]);
      }),
  );

  it.effect(
    "takes the repository's template as the body and keeps a person's edits",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture({
          worktree: { template: "## Summary\n\n- \n" },
        });
        expect(yield* preview(fixture)).toMatchObject({
          body: "## Summary\n\n-",
        });
        expect(
          yield* preview(fixture, {
            body: "Why",
            draft: true,
            message: "Subject\n\nDetails",
            title: "Own title",
          }),
        ).toMatchObject({
          body: "Why",
          commit: { message: "Subject\n\nDetails" },
          draft: true,
          title: "Own title",
        });
      }),
  );

  it.effect("updates the open pull request and keeps its title and body", () =>
    Effect.gen(function* () {
      const fixture = yield* makeShipFixture();
      fixture.codeHost.state.pulls.set(4, {
        base: "release",
        body: "Kept body",
        draft: true,
        head: BRANCH,
        headRevision: HEAD,
        number: 4,
        state: "open",
        title: "Kept title",
      });
      expect(yield* preview(fixture)).toMatchObject({
        body: "Kept body",
        pullRequest: {
          action: "update",
          base: "release",
          number: 4,
          url: "https://github.com/acme/app/pull/4",
        },
        title: "Kept title",
      });
    }),
  );

  it.effect(
    "refuses the default branch, a branch the code host moved past, a checkout with no github.com remote and a pinned head that moved",
    () =>
      Effect.gen(function* () {
        const cases = [
          [{ branch: "main" }, {}, "default branch"],
          [{ behind: 2 }, {}, "2 commit(s)"],
          [{ repository: undefined }, {}, "no github.com remote"],
          [{}, { expectedHeadRevision: revisionOf("f") }, "changed since"],
          [{}, { expectedTree: revisionOf("f") }, "changed since"],
        ] as const;
        yield* Effect.forEach(cases, ([worktree, input, message]) =>
          Effect.gen(function* () {
            const fixture = yield* makeShipFixture({ worktree });
            const error = yield* Effect.flip(preview(fixture, input));
            expect(error.message).toContain(message);
            expect(writes(fixture)).toEqual([]);
          }),
        );
      }),
  );

  it.effect(
    "refuses a ship with nothing to commit, push or change on the pull request",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture({
          worktree: { files: [], remoteRevision: HEAD, tree: HEAD_TREE },
        });
        fixture.codeHost.state.pulls.set(4, {
          base: "main",
          body: "",
          draft: false,
          head: BRANCH,
          headRevision: HEAD,
          number: 4,
          state: "open",
          title: "Same",
        });
        expect((yield* Effect.flip(preview(fixture))).message).toContain(
          "Nothing to ship",
        );
        expect(yield* preview(fixture, { title: "New" })).toMatchObject({
          pullRequest: { action: "update", number: 4 },
          push: { commits: 0 },
          title: "New",
        });
      }),
  );
});

describe("confirming a ship", () => {
  it.effect(
    "commits, pushes, opens the pull request, journals the receipt and links it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const shipped = yield* confirm(
          fixture,
          confirmationOf(yield* preview(fixture, { draft: true })),
        );
        expect(sessionGitShipConfirmResultSchema.parse(shipped)).toEqual(
          shipped,
        );
        expect(shipped).toMatchObject({
          branch: BRANCH,
          committed: true,
          delivery: "new",
          linkId: "prlink_1",
          pullRequest: {
            action: "created",
            number: 7,
            url: "https://github.com/acme/app/pull/7",
          },
          receipt: {
            method: "session.git.ship.confirm",
            target: { id: SESSION_ID, type: "session" },
          },
          repository: REPOSITORY,
          revision: COMMITTED,
        });
        expect(fixture.worktree.state.commits).toMatchObject([
          {
            headRevision: HEAD,
            message: "Fix the login page",
            tree: WORK_TREE,
          },
        ]);
        expect(fixture.worktree.state.pushes).toMatchObject([
          { remote: "origin", repository: REPOSITORY, revision: COMMITTED },
        ]);
        expect(fixture.codeHost.state.pulls.get(7)).toMatchObject({
          base: "main",
          draft: true,
          head: BRANCH,
          title: "Fix the login page",
        });
        expect(fixture.links).toEqual(["command_ship.link"]);
        expect(
          fixture.database
            .prepare(
              "SELECT event_type AS type FROM domain_events WHERE aggregate_type = 'session-ship'",
            )
            .all(),
        ).toEqual([{ type: "pr.shipped" }]);
      }),
  );

  it.effect(
    "answers a retry with the first receipt and ships nothing twice",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        const first = yield* confirm(fixture, confirmation);
        const callsAfterFirst = fixture.codeHost.state.calls.length;
        yield* TestClock.adjust("1 hour");
        const again = yield* confirm(fixture, confirmation);
        expect(again).toEqual({ ...first, delivery: "duplicate" });
        expect(fixture.worktree.state.commits).toHaveLength(1);
        expect(fixture.worktree.state.pushes).toHaveLength(1);
        expect(fixture.codeHost.state.calls).toHaveLength(callsAfterFirst);
      }),
  );

  it.effect(
    "refuses a worktree that changed since the preview, and commits nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.worktree.state.snapshot = {
          ...fixture.worktree.state.snapshot,
          tree: revisionOf("f"),
        };
        const error = yield* Effect.flip(confirm(fixture, confirmation));
        expect(error.message).toContain("changed since the ship preview");
        expect(fixture.worktree.state.commits).toEqual([]);
        expect(writes(fixture)).toEqual([]);
      }),
  );

  it.effect(
    "refuses an expired preview, an edited confirmation and a forged proof",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        const edited = yield* Effect.flip(
          confirm(fixture, { ...confirmation, title: "Edited" }),
        );
        const forged = yield* Effect.flip(
          confirm(fixture, { ...confirmation, proof: "A".repeat(43) }),
        );
        yield* TestClock.adjust("31 seconds");
        const expired = yield* Effect.flip(confirm(fixture, confirmation));
        [edited, forged, expired].forEach((error) => {
          expect(error.message).toContain("no longer matches its preview");
        });
        expect(fixture.worktree.state.commits).toEqual([]);
      }),
  );

  it.effect(
    "fails closed without a push credential and finishes the ship on a retry, committing once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        const signedOut = makeNodeRuntimeError(
          "configuration_invalid",
          "The gh CLI on this Node could not confirm its sign-in.",
        );
        const services = {
          ...fixture.services,
          host: {
            ...fixture.services.host,
            pushAccess: Effect.fail(signedOut),
          },
        };
        const error = yield* Effect.flip(
          confirmShip(services, OPERATOR, confirmation),
        );
        expect(error).toBe(signedOut);
        expect(fixture.worktree.state.pushes).toEqual([]);
        expect(writes(fixture)).toEqual([]);
        const shipped = yield* confirm(fixture, confirmation);
        expect(shipped).toMatchObject({ committed: true, revision: COMMITTED });
        expect(fixture.worktree.state.commits).toHaveLength(1);
        expect(fixture.worktree.state.pushes).toHaveLength(1);
      }),
  );

  it.effect(
    "opens one pull request when its answer was lost, and records it as created on the retry",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          lost: true,
          match: /^POST /u,
          reason: "unavailable",
        });
        yield* Effect.flip(confirm(fixture, confirmation));
        yield* TestClock.adjust("1 hour");
        expect(yield* confirm(fixture, confirmation)).toMatchObject({
          delivery: "new",
          pullRequest: { action: "created", number: 7 },
        });
        expect(writes(fixture)).toEqual(["POST repos/acme/app/pulls"]);
        expect(fixture.worktree.state.commits).toHaveLength(1);
      }),
  );

  it.effect("ships once when two confirmations of one command overlap", () =>
    Effect.gen(function* () {
      const fixture = yield* makeShipFixture();
      const confirmation = confirmationOf(yield* preview(fixture));
      const entered = yield* Deferred.make<boolean>();
      const release = yield* Deferred.make<boolean>();
      fixture.codeHost.state.holds.push({
        match: /^POST /u,
        until: Deferred.succeed(entered, true).pipe(
          Effect.andThen(Deferred.await(release)),
        ),
      });
      const first = yield* Effect.forkChild(confirm(fixture, confirmation));
      yield* Deferred.await(entered);
      const second = yield* Effect.flip(confirm(fixture, confirmation));
      expect(second).toMatchObject({
        code: "storage_conflict",
        retryable: true,
      });
      yield* Deferred.succeed(release, true);
      expect(yield* Fiber.join(first)).toMatchObject({ delivery: "new" });
      expect(writes(fixture)).toEqual(["POST repos/acme/app/pulls"]);
      expect(fixture.worktree.state.commits).toHaveLength(1);
    }),
  );

  it.effect(
    "refuses a pull request retargeted since the preview, and a proposal whose target moved",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture({
          worktree: { files: [], remoteRevision: HEAD, tree: HEAD_TREE },
        });
        const open = {
          base: "main",
          body: "Body",
          draft: false,
          head: BRANCH,
          headRevision: HEAD,
          number: 4,
          state: "open" as const,
          title: "Old",
        };
        fixture.codeHost.state.pulls.set(4, open);
        const confirmation = confirmationOf(
          yield* preview(fixture, { title: "New" }),
        );
        fixture.codeHost.state.pulls.set(4, { ...open, base: "release" });
        const error = yield* Effect.flip(confirm(fixture, confirmation));
        expect(error.message).toContain("no longer matches its preview");
        const pinned = yield* Effect.flip(
          preview(fixture, {
            expectedTarget: {
              base: "main",
              branch: BRANCH,
              pullRequest: 4,
              repository: REPOSITORY,
            },
            title: "New",
          }),
        );
        expect(pinned.message).toContain("target changed");
        expect(writes(fixture)).toEqual([]);
      }),
  );

  it.effect(
    "updates the open pull request when the person changed its title, and pushes no commit the code host holds",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture({
          worktree: { files: [], remoteRevision: HEAD, tree: HEAD_TREE },
        });
        fixture.codeHost.state.pulls.set(4, {
          base: "main",
          body: "Body",
          draft: false,
          head: BRANCH,
          headRevision: HEAD,
          number: 4,
          state: "open",
          title: "Old",
        });
        const shipped = yield* confirm(
          fixture,
          confirmationOf(yield* preview(fixture, { title: "New" })),
        );
        expect(shipped).toMatchObject({
          committed: false,
          pullRequest: { action: "updated", number: 4 },
          revision: HEAD,
        });
        expect(writes(fixture)).toEqual(["PATCH repos/acme/app/pulls/4"]);
        expect(fixture.worktree.state.pushes).toEqual([]);
      }),
  );
});

/** The fixture's services with a push credential the signed-out `gh` refuses. */
const signedOut = (fixture: ShipFixture) => ({
  ...fixture.services,
  host: {
    ...fixture.services.host,
    pushAccess: Effect.fail(
      makeNodeRuntimeError("configuration_invalid", "Signed out."),
    ),
  },
});

describe("a ship's claim on its command", () => {
  it.effect(
    "refuses a confirmation that starts while another of its command reads the code host, and ships once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        const entered = yield* Deferred.make<boolean>();
        const release = yield* Deferred.make<boolean>();
        fixture.codeHost.state.holds.push({
          match: /^GET repos\/acme\/app\/pulls\?head=/u,
          until: Deferred.succeed(entered, true).pipe(
            Effect.andThen(Deferred.await(release)),
          ),
        });
        const first = yield* Effect.forkChild(confirm(fixture, confirmation));
        yield* Deferred.await(entered);
        const second = yield* Effect.flip(confirm(fixture, confirmation));
        expect(second).toMatchObject({
          code: "storage_conflict",
          retryable: true,
        });
        yield* Deferred.succeed(release, true);
        expect(yield* Fiber.join(first)).toMatchObject({ delivery: "new" });
        expect(writes(fixture)).toEqual(["POST repos/acme/app/pulls"]);
        expect(fixture.worktree.state.commits).toHaveLength(1);
      }),
  );

  it.effect(
    "refuses on the first confirmation a commit someone else made on the previewed head",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        fixture.worktree.state.snapshot = {
          ...fixture.worktree.state.snapshot,
          files: [],
          headRevision: revisionOf("9"),
          headTree: WORK_TREE,
          parentRevision: HEAD,
        };
        const error = yield* Effect.flip(confirm(fixture, confirmation));
        expect(error.message).toContain("changed since the ship preview");
        expect(fixture.worktree.state.pushes).toEqual([]);
        expect(writes(fixture)).toEqual([]);
      }),
  );

  it.effect(
    "takes a new preview of a command whose pull request create failed, and opens it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const first = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^POST /u,
          reason: "unavailable",
        });
        yield* Effect.flip(confirm(fixture, first));
        yield* TestClock.adjust("1 second");
        const again = confirmationOf(yield* preview(fixture));
        expect(again.proof).not.toBe(first.proof);
        expect(yield* confirm(fixture, again)).toMatchObject({
          committed: true,
          delivery: "new",
          pullRequest: { action: "created", number: 7 },
        });
        expect(fixture.worktree.state.commits).toHaveLength(1);
        expect(fixture.worktree.state.pushes).toHaveLength(1);
      }),
  );

  it.effect(
    "leaves no claim after a ship refused before any write, so a late replay needs its seal",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(yield* preview(fixture));
        yield* Effect.flip(
          confirmShip(signedOut(fixture), OPERATOR, confirmation),
        );
        yield* TestClock.adjust("1 hour");
        const error = yield* Effect.flip(confirm(fixture, confirmation));
        expect(error.message).toContain("no longer matches its preview");
        expect(fixture.worktree.state.commits).toEqual([]);
        expect(fixture.worktree.state.pushes).toEqual([]);
      }),
  );

  it.effect(
    "refuses a retry of a claimed command once the pull request moved to another base",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture({
          worktree: { files: [], remoteRevision: HEAD, tree: HEAD_TREE },
        });
        const open = {
          base: "main",
          body: "Body",
          draft: false,
          head: BRANCH,
          headRevision: HEAD,
          number: 4,
          state: "open" as const,
          title: "Old",
        };
        fixture.codeHost.state.pulls.set(4, open);
        const confirmation = confirmationOf(
          yield* preview(fixture, { title: "New" }),
        );
        fixture.codeHost.state.refusals.push({
          match: /^PATCH /u,
          reason: "unavailable",
        });
        yield* Effect.flip(confirm(fixture, confirmation));
        fixture.codeHost.state.pulls.set(4, { ...open, base: "release" });
        const error = yield* Effect.flip(confirm(fixture, confirmation));
        expect(error.message).toContain("target changed");
        expect(writes(fixture)).toEqual(["PATCH repos/acme/app/pulls/4"]);
      }),
  );

  it.effect(
    "refuses a preview of a command a merge claimed, as other input and not a defect",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        yield* fixture.services.store.claim({
          identity: {
            actorId: OPERATOR,
            commandId: "command_ship",
            method: "pr.merge.confirm",
            requestDigest: "a".repeat(64),
          },
          inputJson: JSON.stringify({
            commandId: "command_ship",
            headRevision: COMMITTED,
            mergeMethod: "squash",
            number: 4,
            repository: REPOSITORY,
          }),
          targetJson: JSON.stringify({ base: "main", head: BRANCH }),
        });
        const error = yield* Effect.flip(preview(fixture));
        expect(error).toMatchObject({ code: "storage_conflict" });
        expect(error.message).toContain("already used for different input");
      }),
  );

  it.effect(
    "shows a claimed ship to no other Session and to no other edits",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const confirmation = confirmationOf(
          yield* preview(fixture, { title: "Private title" }),
        );
        fixture.codeHost.state.refusals.push({
          match: /^POST /u,
          reason: "unavailable",
        });
        yield* Effect.flip(confirm(fixture, confirmation));
        expect(
          yield* fixture.services.store.findClaim("command_ship"),
        ).toBeDefined();
        const otherSession = yield* Effect.flip(
          preview(fixture, { sessionId: "session_02" }),
        );
        expect(otherSession.message).toContain("holds another ship");
        expect(otherSession.message).not.toContain("Private title");
        const otherTitle = yield* Effect.flip(
          preview(fixture, { title: "Another title" }),
        );
        expect(otherTitle.message).toContain("holds another ship");
        expect(yield* preview(fixture)).toMatchObject({
          sessionId: SESSION_ID,
          title: "Private title",
        });
      }),
  );

  it.effect(
    "keeps the claim once its commit landed, so a retry after a refused pull request still records the commit",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const first = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^POST /u,
          reason: "rejected",
        });
        yield* Effect.flip(confirm(fixture, first));
        expect(fixture.worktree.state.commits).toHaveLength(1);
        expect(
          yield* fixture.services.store.findClaim("command_ship"),
        ).toBeDefined();
        yield* TestClock.adjust("1 second");
        const again = confirmationOf(yield* preview(fixture));
        expect(again.message).toBe(first.message);
        expect(yield* confirm(fixture, again)).toMatchObject({
          committed: true,
          pullRequest: { action: "created", number: 7 },
        });
        expect(fixture.worktree.state.commits).toHaveLength(1);
      }),
  );

  it.effect(
    "keeps an earlier attempt's claim when a retry fails, even before its own first write",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const first = confirmationOf(yield* preview(fixture));
        fixture.codeHost.state.refusals.push({
          match: /^POST /u,
          reason: "unavailable",
        });
        yield* Effect.flip(confirm(fixture, first));
        fixture.codeHost.state.refusals.push({
          match: /^POST /u,
          reason: "rejected",
        });
        yield* Effect.flip(confirm(fixture, first));
        expect(
          yield* fixture.services.store.findClaim("command_ship"),
        ).toBeDefined();
        expect(yield* confirm(fixture, first)).toMatchObject({
          committed: true,
          pullRequest: { action: "created" },
        });
        expect(fixture.worktree.state.commits).toHaveLength(1);
      }),
  );

  it.effect(
    "keeps the claim when a step after the commit or the push fails, and the retry ships once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const { store, worktrees } = fixture.services;
        const afterwards = makeNodeRuntimeError(
          "repository_invalid",
          "Git could not finish.",
        );
        const failingAfter = {
          ...fixture.services,
          worktrees: {
            ...worktrees,
            commit: (commit: Parameters<typeof worktrees.commit>[0]) =>
              worktrees
                .commit(commit)
                .pipe(Effect.andThen(Effect.fail(afterwards))),
          },
        };
        const first = confirmationOf(yield* preview(fixture));
        yield* Effect.flip(confirmShip(failingAfter, OPERATOR, first));
        expect(yield* store.findClaim("command_ship")).toBeDefined();
        const pushFails = {
          ...fixture.services,
          worktrees: {
            ...worktrees,
            push: (push: Parameters<typeof worktrees.push>[0]) =>
              worktrees
                .push(push)
                .pipe(Effect.andThen(Effect.fail(afterwards))),
          },
        };
        yield* Effect.flip(confirmShip(pushFails, OPERATOR, first));
        expect(yield* store.findClaim("command_ship")).toBeDefined();
        expect(yield* confirm(fixture, first)).toMatchObject({
          committed: true,
          pullRequest: { action: "created" },
        });
        expect(fixture.worktree.state.commits).toHaveLength(1);
        expect(fixture.worktree.state.pushes).toHaveLength(1);
      }),
  );

  it.effect(
    "keeps a held claim whose push is still owed when the retry's credential fails before any write",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const unreachable = {
          ...fixture.services,
          worktrees: {
            ...fixture.services.worktrees,
            push: () =>
              Effect.fail(
                makeNodeRuntimeError("repository_unavailable", "No answer."),
              ),
          },
        };
        const first = confirmationOf(yield* preview(fixture));
        yield* Effect.flip(confirmShip(unreachable, OPERATOR, first));
        expect(fixture.worktree.state.pushes).toEqual([]);
        const refused = yield* Effect.flip(
          confirmShip(signedOut(fixture), OPERATOR, first),
        );
        expect(refused.message).toBe("Signed out.");
        expect(
          yield* fixture.services.store.findClaim("command_ship"),
        ).toBeDefined();
        expect(yield* confirm(fixture, first)).toMatchObject({
          committed: true,
          pullRequest: { action: "created" },
        });
        expect(fixture.worktree.state.commits).toHaveLength(1);
        expect(fixture.worktree.state.pushes).toHaveLength(1);
      }),
  );
});
