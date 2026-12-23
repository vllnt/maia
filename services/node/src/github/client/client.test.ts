import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { GithubReadFailure } from "../checks/index.js";
import {
  APP_ID,
  checkRunPayload,
  commentPayload,
  INSTALLATION_ID,
  LINKED_AT,
  PULL_NUMBER,
  PULL_WEB_URL,
  pullPayload,
  REPOSITORY,
  reviewPayload,
} from "../testing/api-fixtures.js";
import { makeFakeGithub } from "../testing/fake-host.js";
import {
  TEST_APP_KEY_PEM,
  TEST_APP_PUBLIC_KEY,
} from "../testing/store-fixture.js";

import { makeGithubClient } from "./client.js";
import { encodeAppKey, loadAppKey } from "./key.js";

/** A client over the fake host, with the clock at the link time. */
const setup = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(LINKED_AT));
  const host = makeFakeGithub(TEST_APP_PUBLIC_KEY);
  const app = yield* makeGithubClient().pipe(Effect.provide(host.layer));
  const key = yield* loadAppKey(yield* encodeAppKey(TEST_APP_KEY_PEM));
  const client = app.forInstallation({
    appId: APP_ID,
    connectionId: "githubconn_0001",
    installationId: INSTALLATION_ID,
    key,
  });
  const input = {
    number: PULL_NUMBER,
    repository: REPOSITORY,
    since: LINKED_AT,
  };
  return { client, host, input };
});

const respondWith =
  (status: number, headers: Record<string, string> = {}) =>
  () =>
    new Response("{}", { headers, status });

const reasonOf = (failure: GithubReadFailure) => failure.reason;

describe("reading a pull request as the App's installation", () => {
  it.effect(
    "reads the pull request, its check runs and both comment lists",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        host.state.checkRuns = [
          checkRunPayload({ conclusion: "failure", id: 11, name: "build" }),
          checkRunPayload({ id: 12, name: "lint", status: "queued" }),
        ];
        host.state.issueComments = [
          commentPayload({
            author: "alice",
            body: "please look",
            createdAt: "2026-11-20T10:05:00.000Z",
            id: 21,
          }),
        ];
        host.state.reviewComments = [
          commentPayload({
            author: "bob",
            body: "nit",
            createdAt: "2026-11-20T10:06:00.000Z",
            id: 31,
          }),
        ];
        const reading = yield* client.readPullRequest(input);
        expect(reading).toMatchObject({
          headSha: pullPayload().head.sha,
          mergeable: true,
          state: "open",
        });
        expect(reading.checkRuns).toEqual([
          { conclusion: "failure", id: 11, name: "build", status: "completed" },
          { id: 12, name: "lint", status: "queued" },
        ]);
        expect(reading.comments).toEqual([
          {
            author: "alice",
            body: "please look",
            createdAt: "2026-11-20T10:05:00.000Z",
            id: 21,
            kind: "issue",
          },
          {
            author: "bob",
            body: "nit",
            createdAt: "2026-11-20T10:06:00.000Z",
            id: 31,
            kind: "review",
          },
        ]);
      }),
  );

  it.effect(
    "asks for comments since the link and for the head commit's check runs",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        yield* client.readPullRequest(input);
        expect(
          host.seen.map(({ method, path }) => `${method} ${path}`),
        ).toEqual([
          `POST /app/installations/${String(INSTALLATION_ID)}/access_tokens`,
          `GET /repos/${REPOSITORY}/pulls/${String(PULL_NUMBER)}`,
          `GET /repos/${REPOSITORY}/commits/${pullPayload().head.sha}/check-runs`,
          `GET /repos/${REPOSITORY}/issues/${String(PULL_NUMBER)}/comments`,
          `GET /repos/${REPOSITORY}/pulls/${String(PULL_NUMBER)}/comments`,
          `GET /repos/${REPOSITORY}/pulls/${String(PULL_NUMBER)}/reviews`,
        ]);
        const issue = host.seen[3];
        expect(issue?.query).toContain(
          `since=${encodeURIComponent(LINKED_AT)}`,
        );
      }),
  );

  it.effect(
    "reads submitted approvals and requests for changes, and no other review",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        host.state.reviews = [
          reviewPayload({ author: "alice", id: 41, state: "APPROVED" }),
          reviewPayload({ author: "bob", id: 42, state: "CHANGES_REQUESTED" }),
          reviewPayload({ author: "carol", id: 43, state: "COMMENTED" }),
          reviewPayload({ author: "dave", id: 44, state: "DISMISSED" }),
          reviewPayload({ author: "erin", id: 45, state: "PENDING" }),
        ];
        const reading = yield* client.readPullRequest(input);
        expect(reading.reviews).toEqual([
          {
            author: "alice",
            body: "Review 41.",
            id: 41,
            state: "approved",
            submittedAt: "2026-11-20T10:07:00.000Z",
          },
          {
            author: "bob",
            body: "Review 42.",
            id: 42,
            state: "changes_requested",
            submittedAt: "2026-11-20T10:07:00.000Z",
          },
        ]);
      }),
  );

  it.effect(
    "sends no request that could open, push to or merge a pull request",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        yield* client.readPullRequest(input);
        yield* TestClock.adjust("2 hours");
        yield* client.readPullRequest(input);
        const writes = host.seen.filter(({ method }) => method !== "GET");
        expect(writes.length).toBeGreaterThan(0);
        writes.forEach(({ method, path }) => {
          expect(`${method} ${path}`).toBe(
            `POST /app/installations/${String(INSTALLATION_ID)}/access_tokens`,
          );
        });
      }),
  );

  it.effect(
    "reads a merged pull request as merged and leaves unknown mergeability out",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        host.state.pull = pullPayload({
          computing: true,
          merged: true,
          state: "closed",
        });
        const reading = yield* client.readPullRequest(input);
        expect(reading.state).toBe("merged");
        expect(reading).not.toHaveProperty("mergeable");
      }),
  );
});

/** The timeline reads among the requests the host saw. */
const timelinePaths = (seen: readonly { readonly path: string }[]) =>
  seen.filter(({ path }) => path.endsWith("/timeline"));

describe("the merge state and the merge queue", () => {
  it.effect(
    "decodes the merge state, and reads no timeline unless the target asks",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        host.state.pull = pullPayload({ mergeableState: "behind" });
        const reading = yield* client.readPullRequest(input);
        expect(reading.mergeableState).toBe("behind");
        expect(reading).not.toHaveProperty("queueRemovedId");
        expect(timelinePaths(host.seen)).toEqual([]);
      }),
  );

  it.effect(
    "names the merge queue's last removal from the timeline's first page, and nothing after a re-add",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        const queued = { ...input, queue: { due: true } };
        host.state.timeline = [
          { event: "labeled", id: 1 },
          { event: "committed", sha: "abc" },
          {
            ["created_at"]: "2026-11-20T10:02:00Z",
            event: "added_to_merge_queue",
            id: 9001,
          },
          {
            ["created_at"]: "2026-11-20T10:03:00Z",
            event: "removed_from_merge_queue",
            id: 9002,
          },
        ];
        expect((yield* client.readPullRequest(queued)).queueRemovedId).toBe(
          9002,
        );
        expect(timelinePaths(host.seen)).toEqual([
          expect.objectContaining({
            path: `/repos/${REPOSITORY}/issues/${String(PULL_NUMBER)}/timeline`,
            query: "per_page=100",
          }),
        ]);
        host.state.timeline = [
          ...host.state.timeline,
          {
            ["created_at"]: "2026-11-20T10:04:00Z",
            event: "added_to_merge_queue",
            id: 9003,
          },
        ];
        expect(yield* client.readPullRequest(queued)).not.toHaveProperty(
          "queueRemovedId",
        );
      }),
  );

  it.effect(
    "reads the timeline on a due poll or a new head, and never for a merged or closed pull request",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        const head = pullPayload().head.sha;
        yield* client.readPullRequest({
          ...input,
          queue: { due: false, lastHeadSha: head },
        });
        expect(timelinePaths(host.seen)).toHaveLength(0);
        yield* client.readPullRequest({
          ...input,
          queue: { due: false, lastHeadSha: "f".repeat(40) },
        });
        expect(timelinePaths(host.seen)).toHaveLength(1);
        host.state.pull = pullPayload({ merged: true, state: "closed" });
        yield* client.readPullRequest({ ...input, queue: { due: true } });
        host.state.pull = pullPayload({ state: "closed" });
        yield* client.readPullRequest({ ...input, queue: { due: true } });
        expect(timelinePaths(host.seen)).toHaveLength(1);
      }),
  );
});

describe("the pull request's address", () => {
  it.effect("is the one GitHub gave, never one built from the link", () =>
    Effect.gen(function* () {
      const { client, host, input } = yield* setup;
      expect((yield* client.readPullRequest(input)).webUrl).toBe(PULL_WEB_URL);
      const moved = "https://code.example.test:8443/a/b/-/changes/41?tab=1";
      host.state.pull = pullPayload({ htmlUrl: moved });
      expect((yield* client.readPullRequest(input)).webUrl).toBe(moved);
    }),
  );

  const refused: readonly (readonly [string, unknown])[] = [
    ["is not https", "http://github.com/example-org/example-repo/pull/7"],
    ["holds credentials", "https://user:secret@github.com/a/b/pull/7"],
    ["is relative", "/example-org/example-repo/pull/7"],
    ["is over the length bound", `https://github.com/${"a".repeat(2048)}`],
    ["holds a control character", "https://github.com/a/b/pull/7\u001B[31m"],
    ["is no string", 7],
    ["is missing", undefined],
  ];

  refused.forEach(([name, htmlUrl]) => {
    it.effect(`is left out when it ${name}, and the reading stays`, () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        host.state.pull = pullPayload({ htmlUrl });
        const reading = yield* client.readPullRequest(input);
        expect(reading).not.toHaveProperty("webUrl");
        expect(reading).toMatchObject({
          headSha: pullPayload().head.sha,
          mergeable: true,
          state: "open",
        });
      }),
    );
  });
});

describe("the installation token", () => {
  it.effect(
    "is reused until a minute before it expires, then minted again",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        const posts = () =>
          host.seen.filter(({ method }) => method === "POST").length;
        yield* client.readPullRequest(input);
        yield* TestClock.adjust("30 minutes");
        yield* client.readPullRequest(input);
        expect(posts()).toBe(1);
        yield* TestClock.adjust("1770 seconds");
        yield* client.readPullRequest(input);
        expect(posts()).toBe(2);
      }),
  );

  it.effect("is minted again after GitHub refuses it", () =>
    Effect.gen(function* () {
      const { client, host, input } = yield* setup;
      yield* client.readPullRequest(input);
      host.state.override.pull = respondWith(401);
      const refused = yield* Effect.flip(client.readPullRequest(input));
      expect(refused.reason).toBe("unauthorized");
      host.state.override = {};
      yield* client.readPullRequest(input);
      expect(host.seen.filter(({ method }) => method === "POST")).toHaveLength(
        2,
      );
    }),
  );

  it.effect("is never sent as anything but a bearer credential on a read", () =>
    Effect.gen(function* () {
      const { client, host, input } = yield* setup;
      yield* client.readPullRequest(input);
      host.seen
        .filter(({ method }) => method === "GET")
        .forEach(({ authorization }) => {
          expect(authorization).toMatch(/^Bearer ghs_redacted_1$/u);
        });
    }),
  );
});

describe("a read GitHub or the network refuses", () => {
  const failures: readonly (readonly [string, () => Response, string])[] = [
    ["a 404", respondWith(404), "not_found"],
    ["a 401", respondWith(401), "unauthorized"],
    ["a 403 without a limit", respondWith(403), "unauthorized"],
    [
      "a 403 at the rate limit",
      respondWith(403, { ["x-ratelimit-remaining"]: "0" }),
      "rate_limited",
    ],
    ["a 429", respondWith(429), "rate_limited"],
    ["a 500", respondWith(500), "unavailable"],
    [
      "a body that is not a pull request",
      () => new Response('{"unexpected":true}'),
      "unavailable",
    ],
    [
      "a body over one MiB",
      () => new Response("x".repeat(1024 * 1024 + 1)),
      "unavailable",
    ],
  ];

  failures.forEach(([name, answer, reason]) => {
    it.effect(`reads as ${reason} on ${name}`, () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        host.state.override.pull = answer;
        expect(
          reasonOf(yield* Effect.flip(client.readPullRequest(input))),
        ).toBe(reason);
      }),
    );
  });

  it.effect("reads as unavailable when the network is down", () =>
    Effect.gen(function* () {
      const { client, host, input } = yield* setup;
      host.state.offline = true;
      expect((yield* Effect.flip(client.readPullRequest(input))).reason).toBe(
        "unavailable",
      );
    }),
  );

  it.effect(
    "reads a missing installation as unauthorized, not as a missing pull request",
    () =>
      Effect.gen(function* () {
        const { client, host, input } = yield* setup;
        host.state.override.token = respondWith(404);
        expect((yield* Effect.flip(client.readPullRequest(input))).reason).toBe(
          "unauthorized",
        );
      }),
  );
});
