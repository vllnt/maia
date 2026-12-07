import { it } from "@effect/vitest";
import { sourceControlRepositoriesListResultSchema } from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  GhReadFailure,
  type GhReadReason,
  type GhVariables,
} from "./gh-cli.js";
import { listSourceControlRepositories, searchTextOf } from "./repositories.js";

type Read = { readonly query: string; readonly variables: GhVariables };

/** GitHub's JSON `null`, which it sends for an absent field or node. */
const GITHUB_NULL: unknown = JSON.parse("null");

const node = (name: string, pushedAt: unknown = GITHUB_NULL) => ({
  description: `The ${name} repository.`,
  isPrivate: name.startsWith("example-org/"),
  nameWithOwner: name,
  pushedAt,
});

const own = [
  node("example-org/maia-app", "2026-12-05T10:00:00Z"),
  node("example-user/notes", "2026-12-04T10:00:00Z"),
  node("example-org/maia-docs"),
];

const body = (search?: readonly object[]) =>
  JSON.stringify({
    data: {
      ...(search === undefined
        ? {}
        : { search: { nodes: search, repositoryCount: 120 } }),
      viewer: { repositories: { nodes: own, totalCount: own.length } },
    },
  });

/** The host's `gh` at its GraphQL boundary: each read recorded, each answered with `text`. */
const hostAnswering = (text: Effect.Effect<string, GhReadFailure>) => {
  const reads: Read[] = [];
  return {
    host: {
      graphql: (query: string, variables: GhVariables) => {
        reads.push({ query, variables });
        return text;
      },
    },
    reads,
  };
};

const failing = (reason: GhReadReason) =>
  hostAnswering(Effect.fail(new GhReadFailure({ reason })));

describe("source-control.repositories.list", () => {
  it.effect(
    "lists the account's own repositories, the latest push first, in one read",
    () =>
      Effect.gen(function* () {
        const { host, reads } = hostAnswering(Effect.succeed(body()));
        const result = yield* listSourceControlRepositories(host, {});
        expect(result).toEqual({
          limited: false,
          method: "source-control.repositories.list",
          provider: "github",
          repositories: [
            {
              description: "The example-org/maia-app repository.",
              host: "github.com",
              name: "example-org/maia-app",
              private: true,
              pushedAt: "2026-12-05T10:00:00Z",
            },
            {
              description: "The example-user/notes repository.",
              host: "github.com",
              name: "example-user/notes",
              private: false,
              pushedAt: "2026-12-04T10:00:00Z",
            },
            {
              description: "The example-org/maia-docs repository.",
              host: "github.com",
              name: "example-org/maia-docs",
              private: true,
            },
          ],
          state: "ready",
        });
        expect(reads).toHaveLength(1);
        expect(reads[0]?.variables).toEqual({ own: 50 });
        expect(reads[0]?.query).not.toMatch(/search\(/u);
      }),
  );

  it.effect(
    "puts the account's own matches first, then the search's others without repeats",
    () =>
      Effect.gen(function* () {
        const { host, reads } = hostAnswering(
          Effect.succeed(
            body([
              node("example-org/maia-app"),
              node("someone-else/maia", "2026-11-01T00:00:00Z"),
            ]),
          ),
        );
        const result = yield* listSourceControlRepositories(host, {
          query: "MAIA",
        });
        expect(result.repositories.map(({ name }) => name)).toEqual([
          "example-org/maia-app",
          "example-org/maia-docs",
          "someone-else/maia",
        ]);
        expect(result.limited).toBe(true);
        expect(reads[0]?.variables).toEqual({
          own: 100,
          q: "MAIA in:name",
          searched: 20,
        });
      }),
  );

  it("searches under one owner for owner/text, and by name otherwise", () => {
    expect(searchTextOf("example-org/ma")).toBe("ma in:name user:example-org");
    expect(searchTextOf("example-org/")).toBe("user:example-org");
    expect(searchTextOf("maia")).toBe("maia in:name");
    expect(searchTextOf("/maia")).toBe("/maia in:name");
    expect(searchTextOf("not an owner/maia")).toBe("not an owner/maia in:name");
  });

  it.effect(
    "drops a malformed node and leaves out a description past its bound",
    () =>
      Effect.gen(function* () {
        const { host } = hostAnswering(
          Effect.succeed(
            JSON.stringify({
              data: {
                viewer: {
                  repositories: {
                    nodes: [
                      GITHUB_NULL,
                      { nameWithOwner: "https://example.com/a/b" },
                      {
                        ...node("example-org/long"),
                        description: "x".repeat(2000),
                      },
                    ],
                    totalCount: 80,
                  },
                },
              },
            }),
          ),
        );
        const result = yield* listSourceControlRepositories(host, {});
        expect(result.repositories).toEqual([
          { host: "github.com", name: "example-org/long", private: true },
        ]);
        expect(result.limited).toBe(true);
        expect(
          sourceControlRepositoriesListResultSchema.safeParse(result).success,
        ).toBe(true);
      }),
  );

  it.effect(
    "answers an empty list with the state that fixes each refusal",
    () =>
      Effect.gen(function* () {
        const reasons: readonly GhReadReason[] = [
          "gh_missing",
          "signed_out",
          "host_authority_off",
          "rate_limited",
          "forbidden",
          "unavailable",
        ];
        const states = yield* Effect.forEach(reasons, (reason) =>
          Effect.map(
            listSourceControlRepositories(failing(reason).host, {}),
            ({ repositories, state }) => [state, repositories.length],
          ),
        );
        expect(states).toEqual([
          ["tool_missing", 0],
          ["signed_out", 0],
          ["host_authority_off", 0],
          ["rate_limited", 0],
          ["unavailable", 0],
          ["unavailable", 0],
        ]);
        const { host } = hostAnswering(Effect.succeed("not json"));
        expect((yield* listSourceControlRepositories(host, {})).state).toBe(
          "unavailable",
        );
      }),
  );

  it.effect("answers unavailable when gh outlasts the list's time limit", () =>
    Effect.gen(function* () {
      const { host } = hostAnswering(Effect.never);
      const fiber = yield* Effect.forkChild(
        listSourceControlRepositories(host, { query: "maia" }),
      );
      yield* TestClock.adjust("4 seconds");
      expect((yield* Fiber.join(fiber)).state).toBe("unavailable");
    }),
  );
});
