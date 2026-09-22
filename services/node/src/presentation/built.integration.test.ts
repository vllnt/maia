import { it } from "@effect/vitest";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  presentationCatalogResultSchema,
  presentationDirectoryResultSchema,
  presentationProjectListResultSchema,
} from "@maiaos/sdk";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

// Share the ordinary disposable Node/CLI fixture without creating Interactions.
import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
  startInteractionTestNode,
  stopInteractionTestNode,
} from "../interaction/built.test-support.js";

const request = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 0,
  page: { limit: 1 },
  viewId: "view_directory",
} as const;

it.live(
  "built presentation CLI reads exact authenticated directory pages and rejects invalid catalog/authentication",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const disposable: { path?: string } = {};
      yield* Effect.addFinalizer(() =>
        disposable.path === undefined
          ? Effect.void
          : fs.exists(disposable.path).pipe(
              Effect.flatMap((exists) =>
                Effect.sync(() => {
                  expect(exists).toBe(false);
                }),
              ),
              Effect.orDie,
            ),
      );
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-present-",
      });
      disposable.path = root;
      const node = yield* startInteractionTestNode(root, "presentation");
      const connection = yield* Effect.tryPromise((signal) =>
        connectNodeApi({
          profile: interactionTestProfile,
          runtimeRootOverride: root,
          signal,
        }),
      );
      const catalog = presentationCatalogResultSchema.parse(
        interactionCliResult(
          yield* runInteractionTestCli(root, ["presentation", "catalog"]),
        ),
      );
      expect(catalog.catalogDigest).toBe(request.catalogDigest);
      const read = (input: unknown) =>
        runInteractionTestCli(root, ["presentation", "directory"], input).pipe(
          Effect.map((output) =>
            presentationDirectoryResultSchema.parse(
              interactionCliResult(output),
            ),
          ),
        );
      expect((yield* read(request)).resources.items).toEqual([]);
      const proofs: string[] = [];
      yield* Effect.forEach(["Personal", "Research"], (name, index) =>
        Effect.gen(function* () {
          const input = {
            commandId: `command_presentation_${String(index)}`,
            name,
          };
          const preview = yield* Effect.tryPromise((signal) =>
            connection.client.previewContainerCreate(input, {
              messageId: `preview_${String(index)}`,
              signal,
            }),
          );
          proofs.push(preview.proof);
          yield* Effect.tryPromise((signal) =>
            connection.client.confirmContainerCreate(
              {
                ...input,
                inputDigest: preview.inputDigest,
                proof: preview.proof,
              },
              { messageId: `confirm_${String(index)}`, signal },
            ),
          );
        }),
      );
      const first = yield* read({ ...request, generation: 1 });
      expect(first.generation).toBe(1);
      expect(first.nodeInstanceId).toBe(connection.status.instanceId);
      expect(first.resources.items).toHaveLength(1);
      expect(first.resources.nextCursor).toBeTypeOf("string");
      const second = yield* read({
        ...request,
        generation: 2,
        page: { afterCursor: first.resources.nextCursor, limit: 1 },
        viewId: "view_other",
      });
      expect(second.generation).toBe(2);
      expect(second.viewId).toBe("view_other");
      expect(second.resources.items).toHaveLength(1);
      expect(second.resources.items[0]?.id).not.toBe(
        first.resources.items[0]?.id,
      );
      yield* Effect.forEach(first.resources.items, (container) =>
        Effect.gen(function* () {
          const projectInput = {
            ...request,
            page: { containerId: container.id, limit: 1 },
          };
          const projects = (input: unknown) =>
            runInteractionTestCli(
              root,
              ["presentation", "projects"],
              input,
            ).pipe(
              Effect.map((output) =>
                presentationProjectListResultSchema.parse(
                  interactionCliResult(output),
                ),
              ),
            );
          expect((yield* projects(projectInput)).resources.projects).toEqual(
            [],
          );
          yield* Effect.forEach(["Notes", "Research"], (name, index) =>
            Effect.gen(function* () {
              const current = yield* Effect.tryPromise((signal) =>
                connection.client.showContainer(
                  { containerId: container.id, limit: 1 },
                  { messageId: `parent_${String(index)}`, signal },
                ),
              );
              const input = {
                commandId: `command_presentation_project_${String(index)}`,
                containerId: container.id,
                expectedContainerRevision: current.container.revision,
                name,
              };
              const preview = yield* Effect.tryPromise((signal) =>
                connection.client.previewProjectCreate(input, {
                  messageId: `project_preview_${String(index)}`,
                  signal,
                }),
              );
              proofs.push(preview.proof);
              yield* Effect.tryPromise((signal) =>
                connection.client.confirmProjectCreate(
                  {
                    ...input,
                    inputDigest: preview.inputDigest,
                    proof: preview.proof,
                  },
                  { messageId: `project_confirm_${String(index)}`, signal },
                ),
              );
            }),
          );
          const firstProjects = yield* projects(projectInput);
          expect(firstProjects.resources.projects).toHaveLength(1);
          expect(firstProjects.membershipCursor).toBeUndefined();
          expect(firstProjects.resources.nextCursor).toBeTypeOf("string");
          const nextProjects = yield* projects({
            ...projectInput,
            generation: 1,
            page: {
              ...projectInput.page,
              afterCursor: firstProjects.resources.nextCursor,
            },
          });
          expect(nextProjects.membershipCursor).toBe(
            firstProjects.resources.nextCursor,
          );
          expect(nextProjects.resources.projects).toHaveLength(1);
          expect(nextProjects.resources.projects[0]?.id).not.toBe(
            firstProjects.resources.projects[0]?.id,
          );
          expect(nextProjects.resources.container.id).toBe(container.id);
          expect(
            interactionCliError(
              yield* runInteractionTestCli(root, ["presentation", "projects"], {
                ...projectInput,
                actorId: "actor_forged",
              }),
            ),
          ).toBe("invalid_argument");
          expect(
            interactionCliError(
              yield* runInteractionTestCli(root, ["presentation", "projects"], {
                ...projectInput,
                page: { containerId: "container_missing", limit: 1 },
              }),
            ),
          ).toBe("resource_not_found");
        }),
      );
      expect(
        interactionCliError(
          yield* runInteractionTestCli(root, ["presentation", "directory"], {
            ...request,
            catalogDigest: "sha256:" + "0".repeat(64),
          }),
        ),
      ).toBe("invalid_argument");
      const runtime = resolveCurrentLocalNodeProfileLocation({
        profile: interactionTestProfile,
        runtimeRootOverride: root,
      }).runtimeDirectory;
      const credentialPath = `${runtime}/auth.token`;
      const credential = yield* fs.readFileString(credentialPath);
      yield* fs.writeFileString(credentialPath, `${"z".repeat(43)}\n`);
      const denied = yield* runInteractionTestCli(root, [
        "presentation",
        "catalog",
      ]);
      expect(denied.code).toBe(69);
      expect(denied.stdout).toBe("");
      expect(denied.stderr.includes(credential.trim())).toBe(false);
      yield* fs.writeFileString(credentialPath, credential);
      yield* stopInteractionTestNode(node, connection.client, [
        ...proofs,
        credential.trim(),
      ]);
      expect(yield* fs.exists(`${runtime}/connection.json`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  60_000,
);
