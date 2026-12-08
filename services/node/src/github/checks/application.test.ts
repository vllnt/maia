import { it } from "@effect/vitest";
import { Effect, Ref } from "effect";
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
    environment: { ["HOME"]: "/home/operator", ["PATH"]: "/usr/bin" },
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
    },
    database: store.operations,
    host: hostReader,
    profile: "test",
    secrets,
  };
  const run = (request: GithubRequest) =>
    executeGithubRequestAs(services, OPERATOR, request);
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
  const link = (connectionId?: string) =>
    Effect.gen(function* () {
      const linked = yield* run({
        method: "pr.link",
        parameters: {
          commandId: `command_link_${connectionId ?? "host"}`,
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
    appLink: () => link(created.connection.connectionId),
    gh,
    host,
    hostLink: () => link(),
    run,
  };
});

type Fixture = Effect.Success<typeof setup>;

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

const confirm = (fixture: Fixture, previewed: Previewed) =>
  fixture.run({
    method: "pr.checks.rerun.confirm",
    parameters: {
      commandId: previewed.commandId,
      inputDigest: previewed.inputDigest,
      linkId: previewed.linkId,
      proof: previewed.proof,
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
        expect(fixture.host.state.reruns).toEqual([]);
        const done = yield* confirm(fixture, previewed);
        expect(done).toMatchObject({
          method: "pr.checks.rerun.confirm",
          receipt: { actorId: OPERATOR, commandId: "command_rerun_1" },
          rerun: [11],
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
      const altered = yield* Effect.flip(
        confirm(fixture, {
          ...previewed,
          proof: `${previewed.proof.slice(0, -1)}${previewed.proof.endsWith("A") ? "B" : "A"}`,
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
      rerunArguments(`/repos/${REPOSITORY}/actions/jobs/11/rerun`),
    ).toEqual(expect.arrayContaining(["--method", "POST"]));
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
