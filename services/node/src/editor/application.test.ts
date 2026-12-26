import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { EditorOpenParameters } from "@maiaos/protocol";
import { Effect, FileSystem, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { listAggregateEvents } from "../events/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import { executeEditorRequest } from "./application.js";
import { makeEditorDatabaseOperations } from "./journal.js";

/**
 * A worktree with one file, a link that leads out of it, and a fake editor
 * that writes its working folder and each argument to `argv.txt`, then exits
 * with `status`.
 */
const fixture = (status = 0) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const base = yield* files.realPath(
      yield* files.makeTempDirectoryScoped({ prefix: "maia-editor-" }),
    );
    const worktree = `${base}/worktree`;
    yield* files.makeDirectory(`${worktree}/src`, { recursive: true });
    yield* files.writeFileString(`${worktree}/src/app.ts`, "export {};\n");
    yield* files.writeFileString(`${base}/outside.txt`, "secret\n");
    yield* files.symlink(`${base}/outside.txt`, `${worktree}/escape.txt`);
    const editor = `${base}/fake-editor`;
    yield* files.writeFileString(
      editor,
      `#!/bin/sh\n{ pwd -P; for word in "$@"; do echo "$word"; done; } > "${base}/argv.txt"\nexit ${String(status)}\n`,
    );
    yield* files.chmod(editor, 0o755);
    const recorded = Effect.map(
      files.readFileString(`${base}/argv.txt`),
      (text) => text.trimEnd().split("\n"),
    );
    const launched = files.exists(`${base}/argv.txt`);
    return { base, editor, launched, recorded, worktree };
  });

const servicesFor = (
  worktree?: string,
  managed?: { readonly verifiedPath?: string },
) => {
  const database = makeSessionTestDatabase();
  return {
    database,
    services: {
      database: {
        ...makeEditorDatabaseOperations(database, Semaphore.makeUnsafe(1)),
        readPrecheckWorkspace: () =>
          Effect.succeed({ rootPath: worktree ?? "" }),
        readSessionWorkingDirectory: () => Effect.succeed(worktree),
        showSession: (sessionId: string) =>
          sessionId === "session_01"
            ? Effect.succeed({
                session: {
                  workspaceId: "workspace_01",
                  ...(managed === undefined
                    ? {}
                    : {
                        worktree: {
                          baseRef: "main",
                          baseRevision: "a".repeat(40),
                          branch: "maia/workspace_01",
                          setup: "none" as const,
                          state: "active" as const,
                        },
                      }),
                },
              })
            : Effect.fail(
                makeNodeRuntimeError("resource_not_found", "No Session."),
              ),
      },
      platform: "linux" as const,
      profile: "test",
      worktrees: { path: () => Effect.succeed(managed?.verifiedPath) },
    },
  };
};

const withEditor = (editorCommand: string) =>
  Effect.provideService(CurrentNodeSettings, {
    ...defaultNodeSettings,
    editorArguments: "--goto {path}:{line}",
    editorCommand,
  });

const openRequest = (
  parameters: Omit<EditorOpenParameters, "commandId"> & {
    readonly commandId?: string;
  },
) => ({
  method: "editor.open" as const,
  parameters: { commandId: "command_01", ...parameters },
});

describe("editor.open", () => {
  it.effect("opens a managed worktree only at its verified root", () =>
    Effect.gen(function* () {
      const { base, editor, launched, recorded, worktree } = yield* fixture();
      const request = openRequest({ sessionId: "session_01" });
      const unavailable = servicesFor(worktree, {});
      const verified = servicesFor(base, { verifiedPath: worktree });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unavailable.database.close();
          verified.database.close();
        }),
      );
      const failure = yield* executeEditorRequest(
        unavailable.services,
        request,
      ).pipe(withEditor(editor), Effect.flip);
      expect(failure.code).toBe("resource_not_found");
      expect(yield* launched).toBe(false);
      yield* executeEditorRequest(verified.services, request).pipe(
        withEditor(editor),
      );
      expect(yield* recorded).toEqual([worktree, worktree]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    "starts the configured editor on a file of the Session's worktree, with no shell, and receipts it",
    () =>
      Effect.gen(function* () {
        const { editor, recorded, worktree } = yield* fixture();
        const { database, services } = servicesFor(worktree);
        const result = yield* executeEditorRequest(
          services,
          openRequest({
            line: 12,
            path: "src/app.ts",
            sessionId: "session_01",
          }),
        ).pipe(withEditor(editor));
        expect(yield* recorded).toEqual([
          worktree,
          "--goto",
          `${worktree}/src/app.ts:12`,
        ]);
        expect(result).toMatchObject({
          delivery: "new",
          editor: { id: "configured", label: "fake-editor" },
          method: "editor.open",
          path: "src/app.ts",
          receipt: { method: "editor.open", state: "succeeded" },
          target: { id: "session_01", kind: "session" },
        });
        expect(
          listAggregateEvents(database, {
            afterAggregateSequence: "0",
            aggregateId: "session_01",
            aggregateType: "editor",
            limit: 10,
          }).map(({ eventType }) => eventType),
        ).toEqual(["editor.opened"]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    "opens a folder with its path alone, and a file whose name holds {line} as it is",
    () =>
      Effect.gen(function* () {
        const { base, editor, recorded, worktree } = yield* fixture();
        const files = yield* FileSystem.FileSystem;
        yield* files.writeFileString(`${worktree}/{line}.hbs`, "\n");
        const { services } = servicesFor(worktree);
        yield* executeEditorRequest(
          services,
          openRequest({ sessionId: "session_01" }),
        ).pipe(withEditor(editor));
        expect(yield* recorded).toEqual([worktree, worktree]);
        yield* files.remove(`${base}/argv.txt`);
        yield* executeEditorRequest(
          services,
          openRequest({
            commandId: "command_02",
            path: "{line}.hbs",
            sessionId: "session_01",
          }),
        ).pipe(withEditor(editor));
        expect(yield* recorded).toEqual([
          worktree,
          "--goto",
          `${worktree}/{line}.hbs:1`,
        ]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("replays a retried command without opening the editor again", () =>
    Effect.gen(function* () {
      const { base, editor, launched, worktree } = yield* fixture();
      const files = yield* FileSystem.FileSystem;
      const { services } = servicesFor(worktree);
      const request = openRequest({ projectId: "project_01" });
      const first = yield* executeEditorRequest(services, request).pipe(
        withEditor(editor),
      );
      yield* files.remove(`${base}/argv.txt`);
      const again = yield* executeEditorRequest(services, request).pipe(
        withEditor(editor),
      );
      expect(yield* launched).toBe(false);
      expect(again).toEqual({ ...first, delivery: "duplicate" });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    "refuses a link out of the worktree, a missing file, an unknown editor and a Session with no folder before any launch",
    () =>
      Effect.gen(function* () {
        const { editor, launched, worktree } = yield* fixture();
        const refusal = (
          parameters: Omit<EditorOpenParameters, "commandId">,
          { services } = servicesFor(worktree),
        ) =>
          executeEditorRequest(services, openRequest(parameters)).pipe(
            withEditor(editor),
            Effect.flip,
            Effect.map(({ code }) => code),
          );
        expect([
          yield* refusal({ path: "escape.txt", sessionId: "session_01" }),
          yield* refusal({ path: "src/none.ts", sessionId: "session_01" }),
          yield* refusal({
            editorId: "com.example.none",
            sessionId: "session_01",
          }),
          yield* refusal({ sessionId: "session_01" }, servicesFor()),
          yield* refusal({ sessionId: "session_02" }),
        ]).toEqual([
          "configuration_invalid",
          "resource_not_found",
          "resource_not_found",
          "configuration_invalid",
          "resource_not_found",
        ]);
        expect(yield* launched).toBe(false);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("fails, retryable, when the editor's command fails at once", () =>
    Effect.gen(function* () {
      const { editor, recorded, worktree } = yield* fixture(3);
      const { database, services } = servicesFor(worktree);
      const refused = yield* executeEditorRequest(
        services,
        openRequest({ sessionId: "session_01" }),
      ).pipe(withEditor(editor), Effect.flip);
      expect(refused).toMatchObject({
        code: "internal_error",
        retryable: true,
      });
      expect(yield* recorded).toEqual([worktree, worktree]);
      expect(
        listAggregateEvents(database, {
          afterAggregateSequence: "0",
          aggregateId: "session_01",
          aggregateType: "editor",
          limit: 10,
        }),
      ).toEqual([]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("refuses an Invocation attachment before anything else", () =>
    Effect.gen(function* () {
      const refused = yield* executeEditorRequest(
        servicesFor().services,
        openRequest({ sessionId: "session_01" }),
        new Uint8Array([1]),
      ).pipe(Effect.flip);
      expect(refused.code).toBe("authentication_failed");
    }),
  );
});

describe("editor.list", () => {
  it.effect(
    "names the configured editor first, available and the default, and an editor missing from the machine as unavailable",
    () =>
      Effect.gen(function* () {
        const { base, editor } = yield* fixture();
        const { services } = servicesFor();
        const list = { method: "editor.list" as const, parameters: {} };
        expect(
          yield* executeEditorRequest(services, list).pipe(withEditor(editor)),
        ).toEqual({
          defaultEditorId: "configured",
          editors: [
            {
              available: true,
              id: "configured",
              label: "fake-editor",
              source: "configured",
            },
          ],
          method: "editor.list",
        });
        expect(
          yield* executeEditorRequest(services, list).pipe(
            withEditor(`${base}/missing-editor`),
          ),
        ).toEqual({
          editors: [
            {
              available: false,
              id: "configured",
              label: "missing-editor",
              source: "configured",
            },
          ],
          method: "editor.list",
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
