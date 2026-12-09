import { it } from "@effect/vitest";
import {
  projectArchiveConfirmResultSchema,
  projectArchivePreviewResultSchema,
  projectListResultSchema,
  projectRestoreConfirmResultSchema,
  projectRestorePreviewResultSchema,
  projectShowResultSchema,
} from "@maiaos/protocol";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  createInteractionTestRepository,
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
  startInteractionTestNode,
  stopInteractionTestNode,
} from "../testing/built-interaction.js";

it.live(
  "archives and restores a Project through the built CLI and authenticated Node",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "m-archive-",
      });
      const node = yield* startInteractionTestNode(root, "archive");
      const { client, descriptor } = yield* Effect.tryPromise((signal) =>
        connectNodeApi({
          profile: interactionTestProfile,
          runtimeRootOverride: root,
          signal,
        }),
      );
      const credential = (yield* fs.readFileString(
        descriptor.credentialPath,
      )).trim();
      const rootPath = yield* createInteractionTestRepository(root);
      const readmePath = `${rootPath}/README.md`;
      const readme = yield* fs.readFileString(readmePath);
      const { project, workspace } = yield* Effect.tryPromise((signal) =>
        client.registerProject(
          {
            commandId: "command_register",
            expectedRevision: "0",
            name: "Archive fixture",
            rootPath,
          },
          { messageId: "request_register", signal },
        ),
      );
      const { session } = yield* Effect.tryPromise((signal) =>
        client.createSession(
          {
            commandId: "command_session",
            expectedRevision: "0",
            workspaceId: workspace.id,
          },
          { messageId: "request_session", signal },
        ),
      );
      const cli = (argv: readonly string[], input?: unknown) =>
        runInteractionTestCli(root, argv, input);
      const archive = {
        commandId: "command_archive",
        expectedRevision: project.revision,
        projectId: project.id,
      };
      const refused = yield* cli(["project", "archive", "--dry-run"], archive);
      expect(interactionCliError(refused)).toBe("storage_conflict");
      expect(refused.stderr).toContain(session.id);
      yield* Effect.tryPromise((signal) =>
        client.stopSession(
          {
            commandId: "command_stop",
            expectedRevision: session.revision,
            sessionId: session.id,
          },
          { messageId: "request_stop", signal },
        ),
      );
      const preview = projectArchivePreviewResultSchema.parse(
        interactionCliResult(
          yield* cli(["project", "archive", "--dry-run"], archive),
        ),
      );
      const confirm = {
        ...archive,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
      const archiveCommand = ["project", "archive", "--confirm-stdin"];
      const archived = projectArchiveConfirmResultSchema.parse(
        interactionCliResult(yield* cli(archiveCommand, confirm)),
      );
      expect(archived.project.archivedAt).toBeDefined();
      expect(archived.receipt.target.id).toBe(project.id);
      expect(
        projectArchiveConfirmResultSchema.parse(
          interactionCliResult(yield* cli(archiveCommand, confirm)),
        ),
      ).toEqual({ ...archived, delivery: "duplicate" });
      const list = cli(["project", "list"]).pipe(
        Effect.map((output) =>
          projectListResultSchema.parse(interactionCliResult(output)),
        ),
      );
      expect((yield* list).items).toEqual([]);
      expect(
        projectShowResultSchema.parse(
          interactionCliResult(yield* cli(["project", "show", project.id])),
        ).project,
      ).toEqual(archived.project);

      const restore = {
        ...archive,
        commandId: "command_restore",
        expectedRevision: archived.project.revision,
      };
      const restorePreview = projectRestorePreviewResultSchema.parse(
        interactionCliResult(
          yield* cli(["project", "restore", "--dry-run"], restore),
        ),
      );
      const restored = projectRestoreConfirmResultSchema.parse(
        interactionCliResult(
          yield* cli(["project", "restore", "--confirm-stdin"], {
            ...restore,
            inputDigest: restorePreview.inputDigest,
            proof: restorePreview.proof,
          }),
        ),
      );
      expect(restored.project).toMatchObject({ id: project.id, revision: "3" });
      expect(restored.project.archivedAt).toBeUndefined();
      expect((yield* list).items).toEqual([restored.project]);
      expect(yield* fs.readFileString(readmePath)).toBe(readme);
      yield* stopInteractionTestNode(node, client, [credential]);
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  { timeout: 90_000 },
);
