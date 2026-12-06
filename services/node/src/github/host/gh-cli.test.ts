import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { HOST_AUTHORITY_DISABLED_ERROR_CODE } from "@maiaos/protocol";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Schedule,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { GithubReadFailure } from "../index.js";
import {
  checkRunPayload,
  LINKED_AT,
  PULL_NUMBER,
  pullPayload,
  REPOSITORY,
} from "../testing/api-fixtures.js";
import { makeFakeGh } from "../testing/fake-gh.js";

import {
  failureOfGhExit,
  failureOfGraphql,
  GithubHostClient,
  githubHostClientLayer,
  type GithubHostInput,
} from "./gh-cli.js";

/** The Node's environment, with every token variable a shell might hold. */
const ENVIRONMENT = {
  ["GH_TOKEN"]: "gho_redacted_env",
  ["GITHUB_TOKEN"]: "ghp_redacted_env",
  ["HOME"]: "/home/operator",
  ["NODE_OPTIONS"]: "--inspect",
  ["PATH"]: "/usr/local/bin:/usr/bin",
  ["USER"]: "operator",
  ["XDG_CONFIG_HOME"]: "/home/operator/.config",
};

const realSpawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/** A `gh` on a temporary PATH that writes its process id, then sleeps far past any limit. */
const hangingGh = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "maia-gh-hang-" });
  const bin = join(home, "bin");
  yield* fs.makeDirectory(bin);
  yield* fs.writeFileString(
    join(bin, "gh"),
    '#!/bin/sh\necho $$ > "$HOME/gh.pid"\nexec sleep 30\n',
  );
  yield* fs.chmod(join(bin, "gh"), 0o755);
  return {
    home,
    path: `${bin}:/usr/bin:/bin`,
    pid: fs.readFileString(join(home, "gh.pid")),
  };
}).pipe(Effect.provide(NodeFileSystem.layer));

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const target = {
  number: PULL_NUMBER,
  repository: REPOSITORY,
  since: LINKED_AT,
};

/** The service through its layer, over a fake `gh`; host authority is on unless the input says otherwise. */
const ENABLED: Pick<GithubHostInput, "hostAuthority"> = {
  hostAuthority: "enabled",
};

/** Host authority switched off, and never set. */
const OFF: readonly Pick<GithubHostInput, "hostAuthority">[] = [
  { hostAuthority: "disabled" },
  {},
];

const setup = (input: Pick<GithubHostInput, "hostAuthority"> = ENABLED) =>
  Effect.gen(function* () {
    const gh = makeFakeGh();
    const client = yield* Effect.gen(function* () {
      return yield* GithubHostClient;
    }).pipe(
      Effect.provide(
        githubHostClientLayer({ environment: ENVIRONMENT, ...input }),
      ),
      Effect.provide(gh.layer),
    );
    return { client, gh };
  });

/** Waits until the fake `gh` has seen the given number of runs. */
const untilRuns = (
  gh: ReturnType<typeof makeFakeGh>,
  count: number,
): Effect.Effect<void> =>
  gh.runs.length >= count
    ? Effect.void
    : Effect.flatMap(Effect.yieldNow, () => untilRuns(gh, count));

describe("whether the Node may read through the host's gh", () => {
  it.effect("is ready when host authority is on and gh is signed in", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      yield* client.ready;
      expect(gh.runs.map(({ args }) => args)).toEqual([
        ["auth", "status", "--hostname", "github.com"],
      ]);
      expect(gh.runs[0]?.stdout).toBe("ignore");
    }),
  );

  it.effect("refuses without running gh while host authority is off", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(OFF, (input) =>
        Effect.gen(function* () {
          const { client, gh } = yield* setup(input);
          const refused = yield* Effect.flip(client.ready);
          expect(refused.code).toBe(HOST_AUTHORITY_DISABLED_ERROR_CODE);
          expect(refused.message).toContain(
            "Reading pull requests through the host's gh CLI needs host authority",
          );
          expect(refused.message).not.toMatch(/Session/u);
          expect(gh.runs).toEqual([]);
        }),
      );
    }),
  );

  it.effect("names a missing gh", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.missing = true;
      const refused = yield* Effect.flip(client.ready);
      expect(refused.code).toBe("configuration_invalid");
      expect(refused.message).toContain("was not found on this Node's PATH");
    }),
  );

  it.effect(
    "says gh could not confirm its sign-in, which covers signed out and offline alike",
    () =>
      Effect.gen(function* () {
        const { client, gh } = yield* setup();
        gh.state.signedIn = false;
        const refused = yield* Effect.flip(client.ready);
        expect(refused.code).toBe("configuration_invalid");
        expect(refused.message).toContain(
          "could not confirm its sign-in to github.com",
        );
        expect(refused.message).toContain("could not reach GitHub");
        expect(refused.message).toContain("gh auth login");
      }),
  );

  it.live(
    "refuses a gh that runs past its time limit, and ends its process",
    () =>
      Effect.gen(function* () {
        const fake = yield* hangingGh;
        const client = yield* Effect.gen(function* () {
          return yield* GithubHostClient;
        }).pipe(
          Effect.provide(
            githubHostClientLayer({
              deadline: Duration.millis(300),
              environment: { ["HOME"]: fake.home, ["PATH"]: fake.path },
              hostAuthority: "enabled",
            }),
          ),
          Effect.provide(realSpawner),
        );
        const refused = yield* Effect.flip(client.ready);
        expect(refused.message).toContain("did not answer");
        const pid = Number((yield* fake.pid).trim());
        expect(pid).toBeGreaterThan(1);
        const ended = yield* Effect.sync(() => isRunning(pid)).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(50)),
            times: 40,
            until: (running) => !running,
          }),
        );
        expect(ended).toBe(false);
      }).pipe(Effect.scoped),
    10_000,
  );
});

describe("what the Node hands gh", () => {
  it.effect(
    "an allow-listed environment without any token, and no argument that asks for one",
    () =>
      Effect.gen(function* () {
        const { client, gh } = yield* setup();
        yield* client.ready;
        yield* client.readPullRequest(target);
        expect(gh.runs.length).toBeGreaterThan(1);
        gh.runs.forEach(({ args, command, env }) => {
          expect(command).toBe("gh");
          expect(env).toEqual({
            ["GH_HOST"]: "github.com",
            ["GH_NO_UPDATE_NOTIFIER"]: "1",
            ["GH_PROMPT_DISABLED"]: "1",
            ["HOME"]: "/home/operator",
            ["NO_COLOR"]: "1",
            ["PATH"]: "/usr/local/bin:/usr/bin",
            ["USER"]: "operator",
            ["XDG_CONFIG_HOME"]: "/home/operator/.config",
          });
          expect(args.join(" ")).not.toMatch(/token/iu);
        });
      }),
  );

  it.effect("GET requests alone, never one that writes", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      yield* client.readPullRequest(target);
      const api = gh.runs.filter(({ args }) => args[0] === "api");
      expect(api).toHaveLength(5);
      api.forEach(({ args }) => {
        expect(args.slice(0, 3)).toEqual(["api", "--method", "GET"]);
        expect(args.at(-1)).toMatch(/^\/repos\/example-org\/example-repo\//u);
      });
    }),
  );
});

describe("a read through gh", () => {
  it.effect("decodes the same reading as the App path", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.host.checkRuns = [
        checkRunPayload({ conclusion: "failure", id: 11, name: "build" }),
      ];
      gh.state.host.pull = pullPayload({ mergeable: false });
      const reading = yield* client.readPullRequest(target);
      expect(reading).toMatchObject({
        checkRuns: [
          { conclusion: "failure", id: 11, name: "build", status: "completed" },
        ],
        headSha: pullPayload().head.sha,
        mergeable: false,
        reviews: [],
        state: "open",
      });
    }),
  );

  it.effect("reads as unavailable when gh answers past the size bound", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.host.pull = {
        ...pullPayload(),
        title: "x".repeat(1024 * 1024 + 1),
      };
      const refused = yield* Effect.flip(client.readPullRequest(target));
      expect(refused.reason).toBe("unavailable");
    }),
  );

  it.effect(
    "reads as unauthorized without running gh while host authority is off",
    () =>
      Effect.gen(function* () {
        const { client, gh } = yield* setup({ hostAuthority: "disabled" });
        const refused = yield* Effect.flip(client.readPullRequest(target));
        expect(refused.reason).toBe("unauthorized");
        expect(gh.runs).toEqual([]);
      }),
  );
});

describe("why gh api refused", () => {
  const cases: readonly (readonly [
    string,
    number,
    string,
    GithubReadFailure["reason"],
  ])[] = [
    [
      "a missing sign-in",
      4,
      "To get started with GitHub CLI, please run:  gh auth login",
      "unauthorized",
    ],
    [
      "the primary rate limit",
      1,
      "gh: API rate limit exceeded for user ID 1. (HTTP 403)",
      "rate_limited",
    ],
    [
      "a secondary rate limit",
      1,
      "gh: You have exceeded a secondary rate limit. (HTTP 403)",
      "rate_limited",
    ],
    ["a 429", 1, "gh: Too Many Requests (HTTP 429)", "rate_limited"],
    ["bad credentials", 1, "gh: Bad credentials (HTTP 401)", "unauthorized"],
    [
      "a forbidden repository",
      1,
      "gh: Resource not accessible (HTTP 403)",
      "unauthorized",
    ],
    ["a missing pull request", 1, "gh: Not Found (HTTP 404)", "not_found"],
    ["a server error", 1, "gh: Server Error (HTTP 502)", "unavailable"],
    [
      "a network failure",
      1,
      "error connecting to api.github.com",
      "unavailable",
    ],
  ];

  cases.forEach(([name, exitCode, stderr, reason]) => {
    it(`reads ${name} as ${reason}`, () => {
      expect(failureOfGhExit(exitCode, stderr).reason).toBe(reason);
    });
  });
});

const ACCESS =
  '{"data":{"viewer":{"login":"octo"},"repository":{"viewerPermission":"READ"}}}';
const LIMITED = {
  exitCode: 1,
  stderr: "gh: You have exceeded a secondary rate limit. (HTTP 403)\n",
};

describe("a GraphQL read through gh", () => {
  it.effect("passes text raw with -f and numbers with -F, and no token", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.graphql = () => ({ exitCode: 0, stdout: ACCESS });
      const body = yield* client.graphql("query{viewer{login}}", {
        first: 25,
        owner: "@etc/passwd",
      });
      expect(body).toBe(ACCESS);
      const run = gh.runs.at(-1);
      expect(run?.args).toEqual([
        "api",
        "graphql",
        "-f",
        "query=query{viewer{login}}",
        "-F",
        "first=25",
        "-f",
        "owner=@etc/passwd",
      ]);
      expect(Object.keys(run?.env ?? {})).not.toContain("GH_TOKEN");
    }),
  );

  it.effect(
    "names a missing gh, a missing sign-in and host authority off",
    () =>
      Effect.gen(function* () {
        const missing = yield* setup();
        missing.gh.state.missing = true;
        const signedOut = yield* setup();
        signedOut.gh.state.graphql = () => ({
          exitCode: 4,
          stderr: "gh auth login",
        });
        const off = yield* setup({ hostAuthority: "disabled" });
        const reasons = yield* Effect.forEach(
          [missing, signedOut, off],
          ({ client }) =>
            Effect.map(
              Effect.flip(client.graphql("query{}", {})),
              ({ reason }) => reason,
            ),
        );
        expect(reasons).toEqual([
          "gh_missing",
          "signed_out",
          "host_authority_off",
        ]);
        expect(off.gh.runs).toEqual([]);
      }),
  );

  it.effect(
    "rests every read through gh after a rate limit, the watcher's too, until the rest ends",
    () =>
      Effect.gen(function* () {
        const { client, gh } = yield* setup();
        gh.state.graphql = () => LIMITED;
        const first = yield* Effect.flip(client.graphql("query{}", {}));
        const runs = gh.runs.length;
        gh.state.graphql = () => ({ exitCode: 0, stdout: ACCESS });
        const resting = yield* Effect.flip(client.graphql("query{}", {}));
        const watcher = yield* Effect.flip(client.readPullRequest(target));
        expect([first.reason, resting.reason, watcher.reason]).toEqual([
          "rate_limited",
          "rate_limited",
          "rate_limited",
        ]);
        expect(gh.runs).toHaveLength(runs);
        yield* TestClock.adjust("119 seconds");
        expect((yield* Effect.flip(client.graphql("query{}", {}))).reason).toBe(
          "rate_limited",
        );
        yield* TestClock.adjust("1 second");
        expect(yield* client.graphql("query{}", {})).toBe(ACCESS);
      }),
  );

  it.effect("counts reads limited together as one limit", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      const release = yield* Deferred.make<boolean>();
      gh.state.hold = Effect.asVoid(Deferred.await(release));
      gh.state.graphql = () => LIMITED;
      const reads = yield* Effect.forkChild(
        Effect.all(
          [1, 2, 3].map(() => Effect.flip(client.graphql("query{}", {}))),
          { concurrency: "unbounded" },
        ),
      );
      yield* untilRuns(gh, 3);
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(reads);
      gh.state.hold = undefined;
      gh.state.graphql = () => ({ exitCode: 0, stdout: ACCESS });
      yield* TestClock.adjust("120 seconds");
      expect(yield* client.graphql("query{}", {})).toBe(ACCESS);
    }),
  );

  it.effect("starts the doubling again after a read answers", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.graphql = () => LIMITED;
      yield* Effect.flip(client.graphql("query{}", {}));
      yield* TestClock.adjust("120 seconds");
      gh.state.graphql = () => ({ exitCode: 0, stdout: ACCESS });
      yield* client.graphql("query{}", {});
      gh.state.graphql = () => LIMITED;
      yield* Effect.flip(client.graphql("query{}", {}));
      gh.state.graphql = () => ({ exitCode: 0, stdout: ACCESS });
      yield* TestClock.adjust("120 seconds");
      expect(yield* client.graphql("query{}", {})).toBe(ACCESS);
    }),
  );

  it.effect("doubles the rest on each limit in a row, up to the bound", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.graphql = () => LIMITED;
      const restOf = (waited: number): Effect.Effect<number, string> =>
        Effect.gen(function* () {
          const before = gh.runs.length;
          yield* TestClock.adjust("60 seconds");
          yield* Effect.flip(client.graphql("query{}", {}));
          return gh.runs.length === before
            ? yield* restOf(waited + 60)
            : waited + 60;
        });
      const rests = yield* Effect.forEach([1, 2, 3, 4, 5], () =>
        Effect.flatMap(Effect.flip(client.graphql("query{}", {})), () =>
          restOf(0),
        ),
      );
      expect(rests).toEqual([120, 240, 480, 960, 960]);
    }),
  );

  it.effect(
    "rests the GraphQL reads after the watcher meets a rate limit",
    () =>
      Effect.gen(function* () {
        const { client, gh } = yield* setup();
        gh.state.apiFailure = {
          exitCode: 1,
          stderr: "gh: API rate limit exceeded for user ID 1. (HTTP 403)",
        };
        yield* Effect.flip(client.readPullRequest(target));
        gh.state.graphql = () => ({ exitCode: 0, stdout: ACCESS });
        const runs = gh.runs.length;
        expect((yield* Effect.flip(client.graphql("query{}", {}))).reason).toBe(
          "rate_limited",
        );
        expect(gh.runs).toHaveLength(runs);
      }),
  );
});

describe("why gh api graphql refused", () => {
  const notFound =
    '{"data":{"repository":null},"errors":[{"type":"NOT_FOUND","message":"Could not resolve"}]}';
  const cases: readonly (readonly [string, number, string, string, string])[] =
    [
      ["a missing sign-in", 4, "", "gh auth login", "signed_out"],
      [
        "a repository it cannot see",
        1,
        notFound,
        "gh: Could not resolve",
        "not_found",
      ],
      [
        "a forbidden repository",
        1,
        '{"errors":[{"type":"FORBIDDEN"}]}',
        "gh: forbidden",
        "forbidden",
      ],
      [
        "a typed rate limit",
        1,
        '{"errors":[{"type":"RATE_LIMITED"}]}',
        "",
        "rate_limited",
      ],
      ["a secondary rate limit", 1, "", LIMITED.stderr, "rate_limited"],
      [
        "bad credentials",
        1,
        "",
        "gh: Bad credentials (HTTP 401)",
        "signed_out",
      ],
      ["a 403", 1, "", "gh: Forbidden (HTTP 403)", "forbidden"],
      ["a server error", 1, "", "gh: Server Error (HTTP 502)", "unavailable"],
      ["a body that is not JSON", 1, "<html>", "", "unavailable"],
      [
        "an error type named like an object member",
        1,
        '{"errors":[{"type":"constructor"}]}',
        "",
        "unavailable",
      ],
    ];

  cases.forEach(([name, exitCode, body, stderr, reason]) => {
    it(`reads ${name} as ${reason}`, () => {
      expect(failureOfGraphql(exitCode, body, stderr).reason).toBe(reason);
    });
  });
});

describe("where GitHub stands on this Node (source-control status)", () => {
  it.effect("reads the version and each working sign-in, never a token", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      const status = yield* client.status;
      expect(status).toStrictEqual({
        accounts: [
          {
            active: true,
            host: "github.com",
            login: "example-user",
            scopes: ["gist", "read:org", "repo", "workflow"],
          },
        ],
        id: "github",
        label: "GitHub",
        state: "ready",
        support: "supported",
        tool: { command: "gh", version: "2.102.0" },
      });
      expect(gh.runs.map(({ args }) => args)).toEqual([
        ["--version"],
        ["auth", "status", "--hostname", "github.com", "--json", "hosts"],
      ]);
      expect(gh.runs.flatMap(({ args }) => args)).not.toContain("--show-token");
      expect(JSON.stringify(status)).not.toMatch(/token|hosts\.yml|keyring/u);
      expect(
        gh.runs.flatMap(({ env }) =>
          ["GH_TOKEN", "GITHUB_TOKEN"].filter((key) => Object.hasOwn(env, key)),
        ),
      ).toEqual([]);
    }),
  );

  it.effect("names a signed-out gh with the command that signs it in", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.signedIn = false;
      const status = yield* client.status;
      expect(status).toMatchObject({
        accounts: [],
        command: "gh auth login",
        state: "signed_out",
        tool: { command: "gh", version: "2.102.0" },
      });
    }),
  );

  it.effect("names a missing gh with how to install it", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.missing = true;
      const status = yield* client.status;
      expect(status).toMatchObject({
        state: "tool_missing",
        tool: { command: "gh" },
      });
      expect(status.reason).toContain("Install it");
      expect(status.tool.version).toBeUndefined();
      expect(gh.runs).toHaveLength(1);
    }),
  );

  it.effect("names a gh too old to report its sign-in as JSON", () =>
    Effect.gen(function* () {
      const { client, gh } = yield* setup();
      gh.state.outdated = true;
      expect((yield* client.status).state).toBe("tool_outdated");
    }),
  );

  it.effect(
    "runs no gh while host authority is off, and says how to turn it on",
    () =>
      Effect.gen(function* () {
        yield* Effect.forEach(OFF, (input) =>
          Effect.gen(function* () {
            const { client, gh } = yield* setup(input);
            const status = yield* client.status;
            expect(status.state).toBe("host_authority_off");
            expect(status.reason).toContain('host_authority = "enabled"');
            expect(gh.runs).toEqual([]);
          }),
        );
      }),
  );

  it.live(
    "names a gh that does not answer in time as unavailable, and ends it",
    () =>
      Effect.gen(function* () {
        const fake = yield* hangingGh;
        const client = yield* Effect.gen(function* () {
          return yield* GithubHostClient;
        }).pipe(
          Effect.provide(
            githubHostClientLayer({
              deadline: Duration.millis(300),
              environment: { ["HOME"]: fake.home, ["PATH"]: fake.path },
              hostAuthority: "enabled",
            }),
          ),
          Effect.provide(realSpawner),
        );
        expect((yield* client.status).state).toBe("unavailable");
        const pid = Number((yield* fake.pid).trim());
        const ended = yield* Effect.sync(() => isRunning(pid)).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(50)),
            times: 40,
            until: (running) => !running,
          }),
        );
        expect(ended).toBe(false);
      }).pipe(Effect.scoped),
    10_000,
  );
});
