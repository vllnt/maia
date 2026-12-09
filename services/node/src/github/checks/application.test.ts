import { it } from "@effect/vitest";
import { Effect, Exit, Ref, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { githubKeyRef } from "../../secret-store/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import { makeGithubHostClient, rerunArguments } from "../host/index.js";
import {
  encodeAppKey,
  executeGithubRequestAs,
  type GithubRequest,
  type GithubRequestServices,
  makeGithubClient,
} from "../index.js";
import {
  checkRunPayload,
  HEAD_SHA,
  LINKED_AT,
  NEXT_HEAD_SHA,
  PULL_NUMBER,
  pullPayload,
  REPOSITORY,
} from "../testing/api-fixtures.js";
import { makeFakeGh } from "../testing/fake-gh.js";
import { LOG_BLOB_ORIGIN, makeFakeGithub } from "../testing/fake-host.js";
import {
  createConnectionRequest,
  makeGithubTestStore,
  OPERATOR,
  TEST_APP_KEY_PEM,
  TEST_APP_PUBLIC_KEY,
} from "../testing/store-fixture.js";

import { makeCheckLogReads, pullKeyOf, takeLogRead } from "./application.js";

const MIB = 1024 * 1024;

/** A failed Actions job's check run: its ID is the job's. */
const failedJob = (id: number, name = "build") =>
  checkRunPayload({ conclusion: "failure", id, name, slug: "github-actions" });

/**
 * One Node with a GitHub App Connection, its key in custody, a fake GitHub, a
 * fake signed-in `gh` under host authority and the checks resource the
 * Node composes once.
 */
const setup = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(LINKED_AT));
  const store = yield* makeGithubTestStore;
  const host = makeFakeGithub(TEST_APP_PUBLIC_KEY);
  const appClient = yield* makeGithubClient().pipe(Effect.provide(host.layer));
  const gh = makeFakeGh();
  const hostReader = yield* makeGithubHostClient({
    environment: { ["HOME"]: "/unused", ["PATH"]: "/usr/bin" },
    hostAuthority: "enabled",
  }).pipe(Effect.provide(gh.layer));
  const secrets = makeMemorySecretStore();
  const services: GithubRequestServices = {
    accountsDirectory: "/unused",
    checks: {
      appClient,
      logReads: yield* Ref.make<ReadonlyMap<string, readonly number[]>>(
        new Map(),
      ),
      previewProofs: makePreviewProofs(),
      rerunLock: yield* Semaphore.make(1),
    },
    database: store.operations,
    host: hostReader,
    profile: "test",
    secrets,
  };
  const runAs = (actorId: string, request: GithubRequest) =>
    executeGithubRequestAs(services, actorId, request);
  const run = (request: GithubRequest) => runAs(OPERATOR, request);
  const created = yield* store.operations.executeGithubRequest(
    OPERATOR,
    createConnectionRequest(),
  );
  if (created.method !== "connection.github.create")
    return yield* Effect.die("The Connection was not created.");
  yield* secrets.put(
    githubKeyRef(created.connection.connectionId),
    yield* encodeAppKey(TEST_APP_KEY_PEM),
  );
  const link = (connectionId?: string, attempt = "") =>
    Effect.gen(function* () {
      const linked = yield* run({
        method: "pr.link",
        parameters: {
          commandId: `command_link_${connectionId ?? "host"}${attempt}`,
          ...(connectionId === undefined ? {} : { connectionId }),
          number: PULL_NUMBER,
          repository: REPOSITORY,
          sessionId: "session_01",
        },
      });
      if (linked.method !== "pr.link") return yield* Effect.die("No link.");
      return linked.link.linkId;
    });
  return {
    appLink: (attempt?: string) =>
      link(created.connection.connectionId, attempt),
    connection: created.connection,
    gh,
    host,
    hostLink: () => link(),
    run,
    runAs,
    services,
    /** Unlinks a link the fixture made, at its first revision. */
    unlink: (linkId: string) =>
      run({
        method: "pr.unlink",
        parameters: {
          commandId: `command_unlink_${linkId}`,
          expectedRevision: "1",
          linkId,
        },
      }),
  };
});

type Fixture = Effect.Success<typeof setup>;

/** A code host's redirect to another address. */
/** The hop a fake log address names; its first has none. */
const hopOf = (url: URL) => Number(url.searchParams.get("hop") ?? "1");

const redirectTo = (location: string) =>
  new Response(undefined, { headers: { location }, status: 302 });

const readLogs = (fixture: Fixture, linkId: string, checkRunId?: number) =>
  Effect.gen(function* () {
    const result = yield* fixture.run({
      method: "pr.checks.log.read",
      parameters: {
        linkId,
        ...(checkRunId === undefined ? {} : { checkRunId }),
      },
    });
    if (result.method !== "pr.checks.log.read")
      return yield* Effect.die("No logs.");
    return result;
  });

const preview = (fixture: Fixture, linkId: string, commandId: string) =>
  Effect.gen(function* () {
    const result = yield* fixture.run({
      method: "pr.checks.rerun.preview",
      parameters: { commandId, linkId },
    });
    if (result.method !== "pr.checks.rerun.preview")
      return yield* Effect.die("No preview.");
    return result;
  });

type Previewed = Effect.Success<ReturnType<typeof preview>>;

/** Confirms a preview, as the operator unless `as` names another actor or changes what it sends. */
const confirm = (
  fixture: Fixture,
  previewed: Previewed,
  as: {
    readonly actorId?: string;
    readonly commandId?: string;
    readonly linkId?: string;
  } = {},
) =>
  fixture.runAs(as.actorId ?? OPERATOR, {
    method: "pr.checks.rerun.confirm",
    parameters: {
      commandId: as.commandId ?? previewed.commandId,
      inputDigest: previewed.inputDigest,
      linkId: as.linkId ?? previewed.linkId,
      proof: previewed.proof ?? "",
      validUntil: previewed.validUntil,
    },
  });

describe("reading a pull request's check logs", () => {
  it.effect(
    "returns the end of each failed Actions job's log, and the redirect it follows carries no token",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [
          failedJob(11),
          checkRunPayload({ conclusion: "success", id: 12, name: "test" }),
        ];
        fixture.host.state.logs[11] = "step 1\nerror: boom\n";
        const result = yield* readLogs(fixture, linkId);
        expect(result.logs).toEqual([
          {
            checkRunId: 11,
            conclusion: "failure",
            name: "build",
            source: "actions",
            truncated: false,
            untrustedLogTail: "step 1\nerror: boom\n",
          },
        ]);
        const logCalls = fixture.host.seen.filter(({ path }) =>
          path.includes("/logs"),
        );
        expect(
          logCalls.map(({ authorization, host }) => ({
            authorized: authorization !== "",
            host,
          })),
        ).toEqual([
          { authorized: true, host: "api.github.com" },
          { authorized: false, host: new URL(LOG_BLOB_ORIGIN).host },
        ]);
      }),
  );

  it.effect(
    "stops reading a log at 8 MiB and returns the end of what it read, marked truncated",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        fixture.host.state.logs[11] =
          "x".repeat(8 * MIB - 5000) +
          "near\n".repeat(1000) +
          "past\n".repeat(MIB / 4);
        const [log] = (yield* readLogs(fixture, linkId)).logs;
        expect(log?.truncated).toBe(true);
        expect(log?.untrustedLogTail).toContain("near\n");
        expect(log?.untrustedLogTail).not.toContain("past");
        expect(log?.untrustedLogTail.length).toBeLessThanOrEqual(16 * 1024);
      }),
  );

  it.effect(
    "strips terminal escapes and masks credentials, keeping GitHub's own mask",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        const fakeToken = "gh" + "p_" + "x".repeat(36);
        fixture.host.state.checkRuns = [failedJob(11)];
        fixture.host.state.logs[11] = [
          "\u001B[31merror\u001B[0m: push refused",
          `token ${fakeToken}`,
          "secret: ***",
        ].join("\n");
        const [log] = (yield* readLogs(fixture, linkId)).logs;
        expect(log?.untrustedLogTail).toBe(
          "error: push refused\ntoken ***\nsecret: ***",
        );
      }),
  );

  it.effect("shows a failed run no Actions job ran by its own output", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.appLink();
      fixture.host.state.checkRuns = [
        checkRunPayload({
          conclusion: "failure",
          id: 21,
          name: "lint",
          output: { summary: "3 problems", title: "Lint failed" },
        }),
      ];
      const [log] = (yield* readLogs(fixture, linkId)).logs;
      expect(log).toMatchObject({ checkRunId: 21, source: "check_output" });
      expect(log?.untrustedLogTail).toContain("3 problems");
      expect(
        fixture.host.seen.some(({ path }) => path.includes("/jobs/")),
      ).toBe(false);
    }),
  );

  it.effect("reads a link's logs ten times an hour at most", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.appLink();
      fixture.host.state.checkRuns = [failedJob(11)];
      fixture.host.state.logs[11] = "error\n";
      yield* Effect.forEach(
        Array.from({ length: 10 }),
        () => readLogs(fixture, linkId),
        { discard: true },
      );
      const refused = yield* Effect.flip(readLogs(fixture, linkId));
      expect(refused).toMatchObject({ code: "saturated", retryable: true });
      yield* TestClock.adjust("1 hour");
      expect((yield* readLogs(fixture, linkId)).logs).toHaveLength(1);
    }),
  );

  it.effect("keeps a pull request's read count when its link is replaced", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.appLink();
      fixture.host.state.checkRuns = [failedJob(11)];
      fixture.host.state.logs[11] = "error\n";
      yield* Effect.forEach(
        Array.from({ length: 10 }),
        () => readLogs(fixture, linkId),
        { discard: true },
      );
      yield* fixture.unlink(linkId);
      const relinked = yield* fixture.appLink("_again");
      expect(relinked).not.toBe(linkId);
      expect(yield* Effect.flip(readLogs(fixture, relinked))).toMatchObject({
        code: "saturated",
      });
    }),
  );

  it.effect(
    "shows a check name as one line, whatever breaks the code host put in it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [
          failedJob(11, "build\tfake\nrow\u2028more\u2029end"),
        ];
        fixture.host.state.logs[11] = "error\n";
        const [log] = (yield* readLogs(fixture, linkId)).logs;
        expect(log?.name).toBe("build fake row more end");
      }),
  );

  it.effect(
    "takes a check run's ID as a positive integer, or reads the answer as broken",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        yield* Effect.forEach(
          [0, -11, 1.5],
          (id) =>
            Effect.gen(function* () {
              fixture.host.state.checkRuns = [failedJob(id)];
              expect(
                yield* Effect.flip(readLogs(fixture, linkId)),
              ).toMatchObject({ code: "transport_failed" });
            }),
          { discard: true },
        );
      }),
  );

  it.effect(
    "refuses an unlinked pull request and one under a revoked Connection",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const hostLinkId = yield* fixture.hostLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        yield* fixture.unlink(hostLinkId);
        expect(
          (yield* Effect.flip(readLogs(fixture, hostLinkId))).code,
        ).not.toBe("saturated");
        const appLinkId = yield* fixture.appLink();
        yield* fixture.run({
          method: "connection.github.revoke",
          parameters: {
            commandId: "command_revoke",
            connectionId: fixture.connection.connectionId,
            expectedRevision: fixture.connection.revision,
          },
        });
        const revoked = yield* Effect.flip(readLogs(fixture, appLinkId));
        expect(revoked.code).not.toBe("saturated");
        expect(
          fixture.host.seen.some(({ path }) => path.includes("/check-runs")),
        ).toBe(false);
        expect(
          fixture.gh.runs.some(({ args }) =>
            args.some((part) => part.includes("/check-runs")),
          ),
        ).toBe(false);
      }),
  );

  it.effect(
    "says host authority is off, and runs no gh, for a host link's logs",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.hostLink();
        const off = makeFakeGh();
        const disabled = yield* makeGithubHostClient({
          environment: { ["HOME"]: "/unused", ["PATH"]: "/usr/bin" },
          hostAuthority: "disabled",
        }).pipe(Effect.provide(off.layer));
        const refused = yield* Effect.flip(
          executeGithubRequestAs(
            { ...fixture.services, host: disabled },
            OPERATOR,
            { method: "pr.checks.log.read", parameters: { linkId } },
          ),
        );
        expect(refused.message).toMatch(/host authority/iu);
        expect(off.runs).toEqual([]);
      }),
  );

  it.effect(
    "follows a log's redirects by hand, without the token, to Actions log hosts over https alone",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        fixture.host.state.logs = { [11]: "error: one hop\n" };
        fixture.host.state.override["log-blob"] = (url) =>
          hopOf(url) >= 2
            ? new Response("error: two hops\n", { status: 200 })
            : redirectTo(`${LOG_BLOB_ORIGIN}/blob/logs/11?hop=2`);
        const [log] = (yield* readLogs(fixture, linkId)).logs;
        expect(log?.untrustedLogTail).toBe("error: two hops\n");
        const logCalls = fixture.host.seen.filter(
          ({ path }) => path.includes("/logs") || path.includes("/blob/"),
        );
        expect(
          logCalls.map(({ authorization, host, redirect }) => ({
            authorized: authorization !== "",
            host,
            redirect,
          })),
        ).toEqual([
          { authorized: true, host: "api.github.com", redirect: "manual" },
          ...[1, 2].map(() => ({
            authorized: false,
            host: new URL(LOG_BLOB_ORIGIN).host,
            redirect: "manual",
          })),
        ]);
        fixture.host.state.override["log-blob"] = (url) =>
          redirectTo(
            `${LOG_BLOB_ORIGIN}/blob/logs/11?hop=${String(hopOf(url) + 1)}`,
          );
        const before = fixture.host.seen.length;
        const endless = yield* Effect.flip(readLogs(fixture, linkId));
        expect(endless.code).toBe("transport_failed");
        expect(
          fixture.host.seen
            .slice(before)
            .filter(({ path }) => path.includes("/blob/")),
        ).toHaveLength(3);
        const beforeRefused = fixture.host.seen.length;
        const refused = yield* Effect.forEach(
          [
            "http://pipelines.actions.githubusercontent.com/blob/logs/11",
            "https://pipelines.actions.githubusercontent.com:8443/blob/logs/11",
            "https://logs.example.com/blob/logs/11",
          ],
          (location) => {
            fixture.host.state.override["log-blob"] = () =>
              redirectTo(location);
            return Effect.flip(readLogs(fixture, linkId));
          },
        );
        refused.forEach((error) => {
          expect(error.code).toBe("transport_failed");
        });
        expect(
          fixture.host.seen
            .slice(beforeRefused)
            .filter(({ path }) => path.includes("/blob/"))
            .map(({ host }) => host),
        ).toEqual([1, 2, 3].map(() => new URL(LOG_BLOB_ORIGIN).host));
      }),
  );

  it.effect(
    "names the missing actions permission when the code host refuses the App",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        fixture.host.state.override["job-logs"] = () =>
          Response.json(
            { message: "Resource not accessible by integration" },
            { status: 403 },
          );
        const refused = yield* Effect.flip(readLogs(fixture, linkId));
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain("actions: read");
      }),
  );

  it.effect("reads a host link's logs through the host's gh", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.hostLink();
      fixture.gh.state.host.checkRuns = [failedJob(11)];
      fixture.gh.state.host.logs[11] = "error: boom\n";
      const [log] = (yield* readLogs(fixture, linkId)).logs;
      expect(log).toMatchObject({
        source: "actions",
        untrustedLogTail: "error: boom\n",
      });
    }),
  );
});

describe("the log read bounds", () => {
  it.effect(
    "bounds each pull request, whatever its case, and each actor across pull requests, and forgets an empty hour",
    () =>
      Effect.gen(function* () {
        const reads = yield* makeCheckLogReads;
        const take = (actorId: string, repository: string, number: number) =>
          takeLogRead(reads, {
            actorId,
            pull: pullKeyOf({ number, repository }),
          });
        yield* Effect.forEach(
          Array.from({ length: 10 }),
          () => take("actor_a", "Example-Org/Example-Repo", 1),
          { discard: true },
        );
        expect(
          yield* Effect.flip(take("actor_b", "example-org/example-repo", 1)),
        ).toMatchObject({ code: "saturated" });
        yield* Effect.forEach(
          [2, 3],
          (number) =>
            Effect.forEach(
              Array.from({ length: 10 }),
              () => take("actor_a", REPOSITORY, number),
              { discard: true },
            ),
          { discard: true },
        );
        expect(
          yield* Effect.flip(take("actor_a", REPOSITORY, 4)),
        ).toMatchObject({ code: "saturated" });
        yield* take("actor_b", REPOSITORY, 4);
        yield* TestClock.adjust("1 hour");
        yield* take("actor_c", REPOSITORY, 5);
        expect([...(yield* Ref.get(reads)).keys()].toSorted()).toEqual(
          [
            "actor:actor_c",
            `pull:${pullKeyOf({ number: 5, repository: REPOSITORY })}`,
          ].toSorted(),
        );
      }),
  );
});

describe("reading checks through the host's gh", () => {
  it.effect(
    "drains gh's standard error while it reads the log, and ends every option list before the path",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.hostLink();
        fixture.gh.state.host.checkRuns = [failedJob(11)];
        fixture.gh.state.host.logs[11] = "error: boom\n";
        fixture.gh.state.logStderrFirst = true;
        const [log] = (yield* readLogs(fixture, linkId)).logs;
        expect(log?.untrustedLogTail).toBe("error: boom\n");
        const apiRuns = fixture.gh.runs.filter(
          ({ args }) => args[0] === "api" && args[1] !== "graphql",
        );
        expect(apiRuns.length).toBeGreaterThan(0);
        apiRuns.forEach(({ args }) => {
          expect(args.at(-2)).toBe("--");
        });
        const logRun = apiRuns.find(({ args }) =>
          args.at(-1)?.endsWith("/logs"),
        );
        expect(logRun?.args).toEqual([
          "api",
          "--method",
          "GET",
          "-H",
          "Accept: application/vnd.github+json",
          "-H",
          "X-GitHub-Api-Version: 2022-11-28",
          "--",
          `/repos/${REPOSITORY}/actions/jobs/11/logs`,
        ]);
      }),
  );
});

describe("rerunning a pull request's failed checks", () => {
  it.effect(
    "a preview shows what a confirmation reruns; a retried confirmation posts once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [
          failedJob(11),
          checkRunPayload({ conclusion: "failure", id: 21, name: "lint" }),
        ];
        const previewed = yield* preview(fixture, linkId, "command_rerun_1");
        expect(previewed.runs).toEqual([
          { checkRunId: 11, name: "build", rerun: "supported" },
          { checkRunId: 21, name: "lint", rerun: "unsupported" },
        ]);
        expect(previewed.scope).toBe("job-and-dependents");
        expect(fixture.host.state.reruns).toEqual([]);
        const done = yield* confirm(fixture, previewed);
        expect(done).toMatchObject({
          method: "pr.checks.rerun.confirm",
          receipt: { actorId: OPERATOR, commandId: "command_rerun_1" },
          rerun: [11],
          scope: "job-and-dependents",
        });
        yield* TestClock.adjust("5 minutes");
        expect(yield* confirm(fixture, previewed)).toEqual({
          ...done,
          delivery: "duplicate",
        });
        expect(fixture.host.state.reruns).toEqual([11]);
      }),
  );

  it.effect(
    "claims a rerun before it asks the code host, and never asks again for a command whose answer it lost",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        const previewed = yield* preview(fixture, linkId, "command_rerun_1");
        const interrupted = {
          ...fixture.services,
          database: {
            ...fixture.services.database,
            recordRerun: () => Effect.interrupt,
          },
        };
        const cut = yield* Effect.exit(
          executeGithubRequestAs(interrupted, OPERATOR, {
            method: "pr.checks.rerun.confirm",
            parameters: {
              commandId: previewed.commandId,
              inputDigest: previewed.inputDigest,
              linkId,
              proof: previewed.proof ?? "",
              validUntil: previewed.validUntil,
            },
          }),
        );
        expect(Exit.hasInterrupts(cut)).toBe(true);
        expect(fixture.host.state.reruns).toEqual([11]);
        const retried = yield* Effect.flip(confirm(fixture, previewed));
        expect(retried.code).toBe("storage_conflict");
        expect(retried.message).toMatch(/jobs 11.*did not record the answer/u);
        expect(fixture.host.state.reruns).toEqual([11]);
        const counted = yield* fixture.services.database.rerunCount({
          headSha: HEAD_SHA,
          pull: pullKeyOf({ number: PULL_NUMBER, repository: REPOSITORY }),
        });
        expect(counted).toBe(1);
      }),
  );

  it.effect(
    "keeps a refused rerun's slot spent, and says so to a retry without asking again",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        fixture.host.state.override["job-rerun"] = () =>
          new Response(JSON.stringify({ message: "Forbidden" }), {
            status: 403,
          });
        const previewed = yield* preview(fixture, linkId, "command_rerun_1");
        yield* Effect.flip(confirm(fixture, previewed));
        const seen = fixture.host.seen.length;
        const retried = yield* Effect.flip(confirm(fixture, previewed));
        expect(retried.message).toMatch(/refused this rerun/u);
        expect(fixture.host.seen.slice(seen)).toEqual([]);
      }),
  );

  it.effect(
    "refuses a confirmation after the head moved or the run went green",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        const moved = yield* preview(fixture, linkId, "command_rerun_moved");
        fixture.host.state.pull = pullPayload({ headSha: NEXT_HEAD_SHA });
        expect(yield* Effect.flip(confirm(fixture, moved))).toMatchObject({
          code: "storage_conflict",
        });
        const green = yield* preview(fixture, linkId, "command_rerun_green");
        fixture.host.state.checkRuns = [
          checkRunPayload({
            conclusion: "success",
            id: 11,
            name: "build",
            slug: "github-actions",
          }),
        ];
        expect(yield* Effect.flip(confirm(fixture, green))).toMatchObject({
          code: "storage_conflict",
        });
        expect(fixture.host.state.reruns).toEqual([]);
      }),
  );

  it.effect("refuses an expired or altered proof", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.appLink();
      fixture.host.state.checkRuns = [failedJob(11)];
      const previewed = yield* preview(fixture, linkId, "command_rerun_1");
      const proof = previewed.proof ?? "";
      const altered = yield* Effect.flip(
        confirm(fixture, {
          ...previewed,
          proof: `${proof.slice(0, -1)}${proof.endsWith("A") ? "B" : "A"}`,
        }),
      );
      expect(altered.code).toBe("storage_conflict");
      yield* TestClock.adjust("121 seconds");
      expect(yield* Effect.flip(confirm(fixture, previewed))).toMatchObject({
        code: "storage_conflict",
      });
      expect(fixture.host.state.reruns).toEqual([]);
    }),
  );

  it.effect("reruns a head commit three times at most", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.appLink();
      fixture.host.state.checkRuns = [failedJob(11)];
      yield* Effect.forEach(
        [1, 2, 3],
        (attempt) =>
          Effect.flatMap(
            preview(fixture, linkId, `command_rerun_${String(attempt)}`),
            (previewed) => confirm(fixture, previewed),
          ),
        { discard: true },
      );
      expect(
        yield* Effect.flip(preview(fixture, linkId, "command_rerun_4")),
      ).toMatchObject({ code: "saturated" });
      expect(fixture.host.state.reruns).toEqual([11, 11, 11]);
    }),
  );

  it.effect(
    "binds a preview to its command, link and actor: none of them can change at confirm",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const appLinkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        const previewed = yield* preview(fixture, appLinkId, "command_rerun_1");
        const refusals = yield* Effect.forEach(
          [
            { commandId: "command_rerun_other" },
            { actorId: "actor_someone_else" },
          ],
          (as) => Effect.flip(confirm(fixture, previewed, as)),
        );
        yield* fixture.unlink(appLinkId);
        const relinked = yield* fixture.appLink("_again");
        const moved = yield* Effect.flip(
          confirm(fixture, previewed, { linkId: relinked }),
        );
        [...refusals, moved].forEach((refused) => {
          expect(refused.code).toBe("storage_conflict");
        });
        expect(fixture.host.state.reruns).toEqual([]);
      }),
  );

  it.effect(
    "refuses a fourth rerun at its confirmation, though every preview came first",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        const previews = yield* Effect.forEach([1, 2, 3, 4], (attempt) =>
          preview(fixture, linkId, `command_rerun_${String(attempt)}`),
        );
        const outcomes = yield* Effect.forEach(previews, (previewed) =>
          Effect.result(confirm(fixture, previewed)),
        );
        expect(outcomes.map(({ _tag }) => _tag)).toEqual([
          "Success",
          "Success",
          "Success",
          "Failure",
        ]);
        expect(outcomes[3]).toMatchObject({ failure: { code: "saturated" } });
        expect(fixture.host.state.reruns).toEqual([11, 11, 11]);
      }),
  );

  it.effect(
    "lets concurrent confirmations take the last rerun once, and posts a concurrent retry once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const linkId = yield* fixture.appLink();
        fixture.host.state.checkRuns = [failedJob(11)];
        const first = yield* preview(fixture, linkId, "command_rerun_1");
        const retried = yield* Effect.all(
          [confirm(fixture, first), confirm(fixture, first)],
          { concurrency: "unbounded" },
        );
        expect(retried.map((done) => done.method)).toEqual([
          "pr.checks.rerun.confirm",
          "pr.checks.rerun.confirm",
        ]);
        expect(fixture.host.state.reruns).toEqual([11]);
        yield* confirm(
          fixture,
          yield* preview(fixture, linkId, "command_rerun_2"),
        );
        const racing = yield* Effect.forEach(["3", "4"], (attempt) =>
          preview(fixture, linkId, `command_rerun_${attempt}`),
        );
        const outcomes = yield* Effect.all(
          racing.map((previewed) => Effect.result(confirm(fixture, previewed))),
          { concurrency: "unbounded" },
        );
        expect(outcomes.map(({ _tag }) => _tag).toSorted()).toEqual([
          "Failure",
          "Success",
        ]);
        expect(fixture.host.state.reruns).toEqual([11, 11, 11]);
      }),
  );

  it.effect("keeps a head's rerun count when its link is replaced", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.appLink();
      fixture.host.state.checkRuns = [failedJob(11)];
      yield* Effect.forEach(
        [1, 2, 3],
        (attempt) =>
          Effect.flatMap(
            preview(fixture, linkId, `command_rerun_${String(attempt)}`),
            (previewed) => confirm(fixture, previewed),
          ),
        { discard: true },
      );
      yield* fixture.unlink(linkId);
      const relinked = yield* fixture.appLink("_again");
      expect(
        yield* Effect.flip(preview(fixture, relinked, "command_rerun_4")),
      ).toMatchObject({ code: "saturated" });
      expect(fixture.host.state.reruns).toEqual([11, 11, 11]);
    }),
  );

  it.effect("reruns a host link's jobs through the host's gh", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const linkId = yield* fixture.hostLink();
      fixture.gh.state.host.checkRuns = [failedJob(11)];
      yield* confirm(fixture, yield* preview(fixture, linkId, "command_rerun"));
      expect(fixture.gh.state.host.reruns).toEqual([11]);
      const posts = fixture.gh.runs.filter(({ args }) => args.includes("POST"));
      expect(posts.map(({ args }) => args.at(-1))).toEqual([
        `/repos/${REPOSITORY}/actions/jobs/11/rerun`,
      ]);
      const reads = fixture.gh.runs.filter(
        ({ args }) => args[0] === "api" && !args.includes("POST"),
      );
      expect(reads.length).toBeGreaterThan(0);
      reads.forEach(({ args }) => {
        expect(args).toContain("GET");
      });
    }),
  );
});

describe("the host gh write", () => {
  it("posts to a job's rerun address and nowhere else", () => {
    expect(
      rerunArguments(`/repos/${REPOSITORY}/actions/jobs/11/rerun`)?.slice(1),
    ).toEqual([
      "--method",
      "POST",
      "-H",
      "Accept: application/vnd.github+json",
      "-H",
      "X-GitHub-Api-Version: 2022-11-28",
      "--",
      `/repos/${REPOSITORY}/actions/jobs/11/rerun`,
    ]);
    [
      `/repos/${REPOSITORY}/pulls/7`,
      `/repos/${REPOSITORY}/actions/runs/11/rerun`,
      `/repos/${REPOSITORY}/actions/jobs/11/rerun?x=1`,
      `/repos/${REPOSITORY}/actions/jobs/11/rerun/../../../merge`,
      `/repos/a/b/c/actions/jobs/11/rerun`,
      `/repos/example-org/../actions/jobs/11/rerun`,
    ].forEach((path) => {
      expect(rerunArguments(path)).toBeUndefined();
    });
  });
});
