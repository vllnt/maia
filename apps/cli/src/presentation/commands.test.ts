import assert from "node:assert/strict";
import test from "node:test";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationCatalogResult,
  type PresentationDirectoryResult,
  type PresentationProjectListResult,
  type PresentationSessionListResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { makeCliNodeOperations } from "../local-node/client.js";

import { makePresentationClient } from "./client.js";

const parameters = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 0,
  page: { afterCursor: "cursor_one", limit: 1 },
  viewId: "view_one",
} as const;
const catalog: PresentationCatalogResult = {
  actions: [],
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  components: [
    "WorkspaceDirectory",
    "WorkspaceReference",
    "ProjectList",
    "ProjectReference",
    "SessionList",
    "SessionReference",
  ],
  method: "presentation.catalog.show",
  releaseQualified: false,
};
const directory: PresentationDirectoryResult = {
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 0,
  method: "presentation.workspace-directory.show",
  nodeInstanceId: "instance_one",
  releaseQualified: false,
  resources: { items: [], method: "container.list" },
  spec: {
    elements: {
      directory: { children: [], props: {}, type: "WorkspaceDirectory" },
    },
    root: "directory",
  },
  viewId: "view_one",
};
const projectParameters = {
  ...parameters,
  page: { ...parameters.page, containerId: "container_one" },
};
const projects: PresentationProjectListResult = {
  ...directory,
  membershipCursor: "cursor_one",
  method: "presentation.project-list.show",
  resources: {
    container: {
      createdAt: "2026-09-20T00:00:00.000Z",
      id: "container_one",
      name: "Personal",
      revision: "1",
      schemaVersion: "maia.container/v1",
      updatedAt: "2026-09-20T00:00:00.000Z",
    },
    method: "container.show",
    projects: [],
  },
  spec: {
    elements: {
      projects: {
        children: [],
        props: { containerId: "container_one", revision: "1" },
        type: "ProjectList",
      },
    },
    root: "projects",
  },
};
const capture = (body = JSON.stringify(parameters)) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: (bounds) =>
      Effect.runPromise(
        Effect.sync(() => {
          assert.deepEqual(bounds, {
            label: "presentation input",
            maxBytes: 8192,
            maxChunks: 32,
          });
          return body;
        }),
      ),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

void test("Session presentation CLI forwards exact membership and Session cursors", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const scope = {
        containerId: "container_one",
        containerRevision: "2",
        projectId: "project_one",
        projectRevision: "3",
      };
      const input = {
        ...parameters,
        page: { afterCursor: "12", limit: 1, projectId: "project_one" },
        target: { ...scope, membershipCursor: "cursor_used" },
      };
      const result: PresentationSessionListResult = {
        ...directory,
        method: "presentation.session-list.show",
        observations: {
          items: [],
          observedAt: "2026-09-20T00:00:05.000Z",
          stallAfterSeconds: 180,
        },
        resources: { items: [], method: "session.list" },
        spec: {
          elements: {
            sessions: { children: [], props: scope, type: "SessionList" },
          },
          root: "sessions",
        },
        target: input.target,
      };
      const dependencies: Partial<CliDependencies> = {
        showSessionList: (value) =>
          Effect.runPromise(
            Effect.sync(() => {
              assert.deepEqual(value, input);
              return { ok: true, value: result } as const;
            }),
          ),
      };
      const cli = makeCli(dependencies as CliDependencies);
      const output = capture(JSON.stringify(input));
      const code = yield* Effect.promise(() =>
        cli(
          ["presentation", "sessions", "--input-stdin", "--json"],
          "0.0.0",
          output.io,
        ),
      );
      assert.equal(code, 0);
      assert.deepEqual(JSON.parse(output.stdout.join("")), {
        ok: true,
        result: { command: result.method, result },
      });
      assert.deepEqual(output.stderr, []);
    }),
  ));
void test("presentation CLI preserves all read results and exact bounded inputs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const dependencies: Partial<CliDependencies> = {
        showPresentationCatalog: (input) =>
          Effect.runPromise(
            Effect.sync(() => {
              calls.push(input);
              return { ok: true, value: catalog } as const;
            }),
          ),
        showProjectList: (input) =>
          Effect.runPromise(
            Effect.sync(() => {
              calls.push(input);
              return { ok: true, value: projects } as const;
            }),
          ),
        showWorkspaceDirectory: (input) =>
          Effect.runPromise(
            Effect.sync(() => {
              calls.push(input);
              return { ok: true, value: directory } as const;
            }),
          ),
      };
      const cli = makeCli((profile) => {
        assert.equal(profile, "fixture");
        return dependencies as CliDependencies;
      });
      yield* Effect.forEach(
        [
          [["catalog"], catalog],
          [["directory", "--input-stdin"], directory],
          [["projects", "--input-stdin"], projects],
        ] as const,
        ([tokens, result]) =>
          Effect.gen(function* () {
            const output = capture(
              JSON.stringify(
                result.method === "presentation.project-list.show"
                  ? projectParameters
                  : parameters,
              ),
            );
            const code = yield* Effect.promise(() =>
              cli(
                ["--profile", "fixture", "presentation", ...tokens, "--json"],
                "0.0.0",
                output.io,
              ),
            );
            assert.equal(code, 0);
            assert.deepEqual(JSON.parse(output.stdout.join("")), {
              ok: true,
              result: { command: result.method, result },
            });
            assert.deepEqual(output.stderr, []);
          }),
      );
      assert.deepEqual(calls, [{}, parameters, projectParameters]);
    }),
  ));

void test("presentation CLI rejects malformed input, authority and unsupported grammar before any operation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const dependencies: Partial<CliDependencies> = {
        showPresentationCatalog: () =>
          Effect.runPromise(
            Effect.sync(() => {
              calls += 1;
              return { ok: true, value: catalog } as const;
            }),
          ),
        showWorkspaceDirectory: () =>
          Effect.runPromise(
            Effect.sync(() => {
              calls += 1;
              return { ok: true, value: directory } as const;
            }),
          ),
      };
      const cli = makeCli(dependencies as CliDependencies);
      const cases = [
        { body: "{", tokens: ["directory", "--input-stdin"] },
        {
          body: JSON.stringify({ ...parameters, actorId: "actor_forged" }),
          tokens: ["directory", "--input-stdin"],
        },
        {
          body: JSON.stringify({
            ...parameters,
            catalogDigest: "sha256:" + "0".repeat(64),
          }),
          tokens: ["directory", "--input-stdin"],
        },
        {
          body: JSON.stringify({ ...parameters, generation: -1 }),
          tokens: ["directory", "--input-stdin"],
        },
        {
          body: JSON.stringify({ ...parameters, page: { limit: 101 } }),
          tokens: ["directory", "--input-stdin"],
        },
        { body: "{}", tokens: ["directory"] },
        { body: "{}", tokens: ["directory", "--input-stdin", "--yes"] },
        { body: "{}", tokens: ["catalog", "extra"] },
        { body: "{}", tokens: ["unknown"] },
        {
          body: JSON.stringify(parameters),
          tokens: ["projects", "--input-stdin"],
        },
        {
          body: JSON.stringify({
            ...projectParameters,
            actorId: "actor_forged",
          }),
          tokens: ["projects", "--input-stdin"],
        },
        { body: "{}", tokens: ["projects"] },
      ];
      yield* Effect.forEach(cases, (entry) =>
        Effect.gen(function* () {
          const output = capture(entry.body);
          assert.notEqual(
            yield* Effect.promise(() =>
              cli(
                ["presentation", ...entry.tokens, "--json"],
                "0.0.0",
                output.io,
              ),
            ),
            0,
          );
          assert.equal(
            JSON.parse(output.stderr.join("")).error.code,
            "invalid_argument",
          );
          assert.deepEqual(output.stdout, []);
        }),
      );
      assert.equal(calls, 0);
    }),
  ));

void test("presentation CLI preserves failure codes without exposing server diagnostics", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture();
      const dependencies: Partial<CliDependencies> = {
        showWorkspaceDirectory: () =>
          Effect.runPromise(
            Effect.succeed({
              error: {
                code: "authentication_failed",
                message: "private server diagnostic",
                retryable: false,
              },
              ok: false,
            } as const),
          ),
      };
      const cli = makeCli(dependencies as CliDependencies);
      assert.notEqual(
        yield* Effect.promise(() =>
          cli(
            ["presentation", "directory", "--input-stdin", "--json"],
            "0.0.0",
            output.io,
          ),
        ),
        0,
      );
      assert.equal(
        JSON.parse(output.stderr.join("")).error.code,
        "authentication_failed",
      );
      assert.equal(
        output.stderr.join("").includes("private server diagnostic"),
        false,
      );
      assert.deepEqual(output.stdout, []);
    }),
  ));

void test("presentation client rejects invalid page before SDK discovery", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let discoveries = 0;
      const client = makePresentationClient(
        makeCliNodeOperations({
          connector: () =>
            Effect.runPromise(
              Effect.gen(function* () {
                discoveries += 1;
                return yield* Effect.fail(new Error("Unexpected discovery"));
              }),
            ),
          discoveryOptions: {},
        }),
      );
      const result = yield* Effect.promise(() =>
        client.showWorkspaceDirectory({ ...parameters, page: { limit: 101 } }),
      );
      assert.equal(result.ok, false);
      if (result.ok) throw new Error("Invalid request succeeded");
      assert.equal(result.error.code, "invalid_argument");
      assert.equal(discoveries, 0);
    }),
  ));
